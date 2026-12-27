import { eq, getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { processSyncBody } from "./server";
import { createTestDb } from "./test-helpers";

const ctx = await createTestDb();
const { db } = ctx;
const A = ctx.userId;
const B = ctx.otherUserId;
beforeEach(() => ctx.reset());

let seq = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const T = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();

const cat = (name: string, t = 1, id = uuid()) => ({
  opId: uuid(), operation: "create", entity: "category", entityId: id, createdAt: T(t),
  payload: { id, name, createdAt: T(t), updatedAt: T(t), deletedAt: null },
});
const sub = (categoryId: string, name: string, t = 2, id = uuid()) => ({
  opId: uuid(), operation: "create", entity: "subcategory", entityId: id, createdAt: T(t),
  payload: { id, categoryId, name, createdAt: T(t), updatedAt: T(t), deletedAt: null },
});
const exp = (categoryId: string, id = uuid(), t = 3, amount = 200) => ({
  opId: uuid(), operation: "create", entity: "expense", entityId: id, createdAt: T(t),
  payload: {
    id, description: "Cena", categoryId, subcategoryId: null, currency: "USD", amount, fxToBaseSnapshot: 1670,
    baseAmountSnapshot: amount * 1670, spentAt: T(0), createdAt: T(t), updatedAt: T(t), deletedAt: null,
  },
});
const fx = (rate: number, t = 1) => ({
  opId: uuid(), operation: "update", entity: "fx_rate", entityId: "USD", createdAt: T(t),
  payload: { currency: "USD", rateToBase: rate, updatedAt: T(t) },
});
const budget = (scope: string, limit: number, t = 1, deletedAt: string | null = null, operation = "update") => ({
  opId: uuid(), operation, entity: "budget", entityId: scope, createdAt: T(t),
  payload: { scope, monthlyLimit: limit, updatedAt: T(t), deletedAt },
});
const send = async (user: string, ops: unknown[]) => {
  const r = await processSyncBody(db, user, { ops });
  if (r.status !== 200) throw new Error("status " + r.status);
  return r.body.results;
};

describe("aislamiento entre usuarios", () => {
  it("dos usuarios pueden tener la misma categoría y la misma cotización sin fusionarse entre sí", async () => {
    const ca = uuid(), cb = uuid();
    expect((await send(A, [cat("Comida", 1, ca), fx(1670)])).map((r) => r.status)).toEqual(["applied", "applied"]);
    expect((await send(B, [cat("comida", 1, cb), fx(1700)])).map((r) => r.status)).toEqual(["applied", "applied"]);
    const rows = await db.select().from(schema.categories);
    expect(rows.map((r) => [r.id, r.userId]).sort()).toEqual([[ca, A], [cb, B]].sort());
    const rates = await db.select().from(schema.fxRates);
    expect(rates.find((r) => r.userId === A)?.rateToBase).toBe(1670);
    expect(rates.find((r) => r.userId === B)?.rateToBase).toBe(1700);
  });

  it("el mismo op_id en dos usuarios no cuenta como duplicado (la idempotencia es por usuario)", async () => {
    const op = cat("X");
    expect((await send(A, [op]))[0]?.status).toBe("applied");
    expect((await send(A, [op]))[0]?.status).toBe("duplicate");
    expect((await send(B, [op]))[0]?.status).toBe("error"); // mismo id de categoría: pertenece a A
    const other = uuid();
    expect((await send(B, [{ ...op, entityId: other, payload: { ...op.payload, id: other } }]))[0]?.status).toBe("applied"); // mismo op_id, otra cuenta
    expect(await db.select().from(schema.syncQueue)).toHaveLength(2); // la op rechazada hizo rollback también de su registro
  });

  it("no se puede pisar ni borrar una fila ajena conociendo su id", async () => {
    const c = uuid(), e = uuid();
    await send(A, [cat("Comida", 1, c), exp(c, e, 2, 200)]);

    // B reenvía el mismo id de gasto con datos distintos y más nuevos, y un borrado
    const evilCat = { ...cat("Hack", 9, c) };
    const evilExp = { ...exp(c, e, 9, 1) };
    const r = await send(B, [evilCat, evilExp]);
    expect(r.map((x) => x.status)).toEqual(["error", "error"]);
    expect(r[0]?.error).toBe("Identificador no disponible");

    const [row] = await db.select().from(schema.expenses).where(eq(schema.expenses.id, e));
    expect(row).toMatchObject({ userId: A, amount: 200, description: "Cena", deletedAt: null });
    const [category] = await db.select().from(schema.categories).where(eq(schema.categories.id, c));
    expect(category).toMatchObject({ userId: A, name: "Comida" });
    // B no recibió nada
    expect((await db.select().from(schema.expenses).where(eq(schema.expenses.userId, B)))).toHaveLength(0);
  });

  it("no se puede colgar un gasto o detalle de una categoría ajena", async () => {
    const c = uuid();
    await send(A, [cat("Comida", 1, c)]);
    const r = await send(B, [exp(c), sub(c, "Cafés")]);
    expect(r.map((x) => x.status)).toEqual(["error", "error"]);
    expect(r[0]?.error).toBe("La categoría no existe en el servidor");
    expect(await db.select().from(schema.expenses)).toHaveLength(0);
    expect(await db.select().from(schema.subcategories)).toHaveLength(0);
  });

  it("los alias de fusión por nombre son por usuario: una fusión de A no redirige ids de B", async () => {
    const a1 = uuid(), a2 = uuid();
    await send(A, [cat("Comida", 1, a1)]);
    expect((await send(A, [cat("COMIDA", 2, a2)]))[0]).toMatchObject({ status: "merged", canonicalId: a1 });
    // B usa el id a2 (colisión de id con el alias de A): no se redirige a la categoría de A
    const r = await send(B, [cat("Otra", 3, a2)]);
    expect(r[0]?.status).toBe("applied");
    const [row] = await db.select().from(schema.categories).where(eq(schema.categories.id, a2));
    expect(row?.userId).toBe(B);
  });

  it("un usuario sin datos no ve ni modifica los de otro (conteos por usuario)", async () => {
    const c = uuid();
    await send(A, [cat("Comida", 1, c), exp(c), exp(c), fx(1670), budget("global", 500000)]);
    for (const table of [schema.categories, schema.expenses, schema.fxRates, schema.syncQueue, schema.budgets] as const) {
      expect((await db.select().from(table).where(eq(table.userId, B))).length, getTableName(table)).toBe(0);
    }
  });
});

describe("presupuestos sincronizados", () => {
  it("global y por categoría; el LWW conserva el más nuevo", async () => {
    const c = uuid();
    await send(A, [cat("Comida", 1, c)]);
    const r = await send(A, [budget("global", 500000, 1), budget(c, 100000, 1), budget("global", 600000, 5)]);
    expect(r.map((x) => x.status)).toEqual(["applied", "applied", "applied"]);
    expect((await send(A, [budget("global", 1, 3)]))[0]?.status).toBe("stale"); // llega tarde: más viejo que lo guardado
    const rows = await db.select().from(schema.budgets).where(eq(schema.budgets.userId, A));
    expect(rows.find((x) => x.scope === "global")?.monthlyLimit).toBe(600000);
    expect(rows.find((x) => x.scope === c)).toMatchObject({ monthlyLimit: 100000, categoryId: c });
  });

  it("borrar un presupuesto lo deja como tombstone y gana el borrado en empate exacto", async () => {
    await send(A, [budget("global", 500000, 1)]);
    await send(A, [budget("global", 500000, 2, T(2), "delete")]);
    await send(A, [budget("global", 700000, 2)]); // mismo instante, vivo: pierde contra el borrado
    const [row] = await db.select().from(schema.budgets);
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.monthlyLimit).toBe(500000);
  });

  it("rechaza categoría inexistente/ajena, límites inválidos y entityId distinto del scope", async () => {
    const c = uuid();
    await send(A, [cat("Comida", 1, c)]);
    expect((await send(B, [budget(c, 1000)]))[0]?.error).toBe("La categoría no existe en el servidor");
    expect((await send(A, [budget("global", 0)]))[0]?.status).toBe("error");
    expect((await send(A, [budget("global", -5)]))[0]?.status).toBe("error");
    expect((await send(A, [budget("global", 1e15)]))[0]?.status).toBe("error");
    expect((await send(A, [{ ...budget("global", 10), entityId: c }]))[0]?.error).toBe("entityId no coincide con el payload");
    expect((await send(A, [budget("no-es-uuid", 10)]))[0]?.status).toBe("error");
  });

  it("el presupuesto de una categoría fusionada por nombre se guarda bajo el id canónico", async () => {
    const c1 = uuid(), c2 = uuid();
    await send(A, [cat("Comida", 1, c1)]);
    await send(A, [cat("comida", 2, c2)]); // merged -> c1
    await send(A, [budget(c2, 123000, 3)]);
    const rows = await db.select().from(schema.budgets);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: c1, categoryId: c1, monthlyLimit: 123000 });
  });
});
