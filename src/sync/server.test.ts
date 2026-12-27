import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { createTestDb } from "./test-helpers";
import { processSyncBody, type SyncDb } from "./server";

const ctx = await createTestDb();
const { db } = ctx;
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
const exp = (categoryId: string, o: Partial<{ id: string; t: number; amount: number; fx: number; base: number; subId: string | null; deletedAt: string | null; operation: string; currency: string }> = {}) => {
  const id = o.id ?? uuid(); const t = o.t ?? 3; const fx = o.fx ?? 1670; const amount = o.amount ?? 200;
  return {
    opId: uuid(), operation: o.operation ?? "create", entity: "expense", entityId: id, createdAt: T(t),
    payload: {
      id, description: "Cena", categoryId, subcategoryId: o.subId ?? null, currency: o.currency ?? "USD", amount,
      fxToBaseSnapshot: fx, baseAmountSnapshot: o.base ?? amount * fx, spentAt: T(0),
      createdAt: T(t), updatedAt: T(t), deletedAt: o.deletedAt ?? null,
    },
  };
};
const send = async (ops: unknown[]) => {
  const r = await processSyncBody(db, ctx.userId, { ops });
  if (r.status !== 200) throw new Error("status " + r.status);
  return r.body.results;
};

describe("POST /api/sync (núcleo)", () => {
  it("aplica en orden de FK aunque lleguen invertidos y guarda números exactos", async () => {
    const c = cat("Comida"); const s = sub(c.entityId, "Restaurante"); const e = exp(c.entityId, { subId: s.entityId });
    const results = await send([e, s, c]);
    expect(results.map((r) => r.status)).toEqual(["applied", "applied", "applied"]);
    const [row] = await db.select().from(schema.expenses);
    expect(row).toMatchObject({ amount: 200, fxToBaseSnapshot: 1670, baseAmountSnapshot: 334000, subcategoryId: s.entityId });
    expect(results[0]?.serverUpdatedAt).toBe(T(3));
  });

  it("es idempotente por op_id (incluye repetido dentro del mismo lote)", async () => {
    const c = cat("Comida"); const e = exp(c.entityId);
    expect((await send([c, e])).map((r) => r.status)).toEqual(["applied", "applied"]);
    expect((await send([c, e, e])).map((r) => r.status)).toEqual(["duplicate", "duplicate", "duplicate"]);
    expect(await db.select().from(schema.expenses)).toHaveLength(1);
    expect(await db.select().from(schema.syncQueue)).toHaveLength(2);
  });

  it("Last-Write-Wins: una edición vieja no pisa a una nueva", async () => {
    const c = cat("Comida"); const id = uuid();
    await send([c, exp(c.entityId, { id, t: 3 })]);
    expect((await send([exp(c.entityId, { id, t: 10, amount: 300, operation: "update" })]))[0]?.status).toBe("applied");
    expect((await send([exp(c.entityId, { id, t: 5, amount: 999, operation: "update" })]))[0]?.status).toBe("stale");
    const [row] = await db.select().from(schema.expenses).where(eq(schema.expenses.id, id));
    expect(row).toMatchObject({ amount: 300, baseAmountSnapshot: 501000 });
  });

  it("soft-delete: un alta vieja no resucita al gasto borrado; el borrado gana el empate", async () => {
    const c = cat("Comida"); const id = uuid();
    await send([c, exp(c.entityId, { id, t: 3 })]);
    await send([exp(c.entityId, { id, t: 8, operation: "delete", deletedAt: T(8) })]);
    expect((await send([exp(c.entityId, { id, t: 4, operation: "update" })]))[0]?.status).toBe("stale");
    const [row] = await db.select().from(schema.expenses).where(eq(schema.expenses.id, id));
    expect(row?.deletedAt).not.toBeNull();

    const id2 = uuid();
    await send([exp(c.entityId, { id: id2, t: 6 })]);
    await send([exp(c.entityId, { id: id2, t: 6, operation: "delete", deletedAt: T(6) })]);
    const [row2] = await db.select().from(schema.expenses).where(eq(schema.expenses.id, id2));
    expect(row2?.deletedAt).not.toBeNull();
  });

  it("fusiona categorías y detalles por nombre normalizado y remapea referencias", async () => {
    const a = cat("Comida", 1); const b = cat("  comida ".trim().toUpperCase(), 2);
    const subA = sub(a.entityId, "Restaurante", 3); const subB = sub(b.entityId, "restaurante", 4);
    const r1 = await send([a, subA]);
    expect(r1.map((r) => r.status)).toEqual(["applied", "applied"]);

    const r2 = await send([b, subB]);
    expect(r2[0]).toMatchObject({ status: "merged", canonicalId: a.entityId });
    expect(r2[1]).toMatchObject({ status: "merged", canonicalId: subA.entityId });

    // El dispositivo B sigue usando sus ids locales: el servidor los traduce.
    const e = exp(b.entityId, { subId: subB.entityId });
    expect((await send([e]))[0]?.status).toBe("applied");
    const [row] = await db.select().from(schema.expenses);
    expect(row).toMatchObject({ categoryId: a.entityId, subcategoryId: subA.entityId });
    expect(await db.select().from(schema.categories)).toHaveLength(1);
    expect(await db.select().from(schema.subcategories)).toHaveLength(1);
  });

  it("un error en una operación no bloquea a las demás y no se registra en el log", async () => {
    const c = cat("Comida");
    const bad = exp(c.entityId, { base: 1 }); // snapshot inconsistente
    const orphan = exp(uuid()); // categoría inexistente
    const garbage = { opId: uuid(), entity: "expense", payload: {} };
    const good = exp(c.entityId, { t: 4 });
    const results = await send([bad, orphan, garbage, good, c]);
    expect(results.map((r) => r.status)).toEqual(["error", "error", "error", "applied", "applied"]);
    expect(results[0]?.error).toMatch(/inconsistente/);
    expect(results[1]?.error).toMatch(/categoría/);
    expect(await db.select().from(schema.expenses)).toHaveLength(1);
    expect(await db.select().from(schema.syncQueue)).toHaveLength(2);
    // Reintentar la corregida funciona: no quedó marcada como procesada.
    expect((await send([{ ...bad, payload: { ...bad.payload, baseAmountSnapshot: 334000 } }]))[0]?.status).toBe("applied");
  });

  it("valida detalle de otra categoría, borrado sin deletedAt y cotización de la moneda base", async () => {
    const c = cat("Comida"); const o = cat("Ocio"); const s = sub(o.entityId, "Cine");
    await send([c, o, s]);
    expect((await send([exp(c.entityId, { subId: s.entityId })]))[0]?.error).toMatch(/no pertenece/);
    expect((await send([exp(c.entityId, { operation: "delete" })]))[0]?.error).toMatch(/deletedAt/);
    expect((await send([exp(c.entityId, { currency: "ARS" })]))[0]?.error).toMatch(/base/);
  });

  it("fx_rate: LWW por moneda; rechaza ARS", async () => {
    const fx = (currency: string, rate: number, t: number) => ({
      opId: uuid(), operation: "update", entity: "fx_rate", entityId: currency, createdAt: T(t),
      payload: { currency, rateToBase: rate, updatedAt: T(t) },
    });
    expect((await send([fx("USD", 1670, 1)]))[0]?.status).toBe("applied");
    expect((await send([fx("USD", 1671, 5)]))[0]?.status).toBe("applied");
    expect((await send([fx("USD", 1600, 3)]))[0]?.status).toBe("stale");
    expect((await send([fx("ARS", 1, 3)]))[0]?.status).toBe("error");
    const [row] = await db.select().from(schema.fxRates);
    expect(row).toMatchObject({ currency: "USD", rateToBase: 1671 });
  });

  it("acepta timestamps en formato Postgres y rechaza sobres inválidos", async () => {
    const c = cat("Comida");
    const pgStyle = { ...c, createdAt: "2026-01-01 00:00:01+00", payload: { ...c.payload, createdAt: "2026-01-01 00:00:01+00", updatedAt: "2026-01-01 00:00:01.000000+00" } };
    expect((await send([pgStyle]))[0]).toMatchObject({ status: "applied", serverUpdatedAt: T(1) });
    expect((await processSyncBody(db, ctx.userId, { ops: [] })).status).toBe(400);
    expect((await processSyncBody(db, ctx.userId, "x")).status).toBe(400);
    expect((await processSyncBody(db, ctx.userId, { ops: Array.from({ length: 51 }, () => cat("x")) })).status).toBe(400);
  });

  it("violación de integridad (nombre duplicado) es un rechazo permanente de esa operación", async () => {
    const a = cat("A", 1); const b = cat("B", 2);
    await send([a, b]);
    const rename = { ...b, opId: uuid(), operation: "update", createdAt: T(5), payload: { ...b.payload, name: "a", updatedAt: T(5) } };
    const [r] = await send([rename]);
    expect(r).toMatchObject({ status: "error", error: expect.stringMatching(/Conflicto/) });
  });

  it("un fallo transitorio de base de datos se propaga (el cliente debe reintentar, no marcar error)", async () => {
    const broken = { transaction: async () => { throw new Error("ECONNRESET"); } } as unknown as SyncDb;
    await expect(processSyncBody(broken, ctx.userId, { ops: [cat("X")] })).rejects.toThrow("ECONNRESET");
  });
});
