import "fake-indexeddb/auto";
import Dexie from "dexie";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BackupError, exportBackup, parseBackup, previewRestore, restoreBackup, planTotals } from "./backup";
import { GastosDB } from "./db";
import { createCategory, createExpense, createSubcategory, deleteExpense, newId, saveFxRate, setBudget, updateExpense, ValidationError } from "./repo";

let a: GastosDB;
let b: GastosDB;
beforeEach(() => {
  a = new GastosDB(`a-${newId()}`);
  b = new GastosDB(`b-${newId()}`);
});

const spentAt = "2026-01-05T12:00:00.000Z";
async function seed(db: GastosDB) {
  const cat = await createCategory(db, "Comida");
  const sub = await createSubcategory(db, cat.id, "Restaurante");
  const e1 = await createExpense(db, { description: "Cena", categoryId: cat.id, subcategoryId: sub.id, currency: "USD", amount: 200, rateToBase: 1670, spentAt });
  const e2 = await createExpense(db, { description: "Borrado", categoryId: cat.id, subcategoryId: null, currency: "ARS", amount: 50, rateToBase: 1, spentAt });
  await deleteExpense(db, e2.id);
  await setBudget(db, cat.id, 100000);
  await setBudget(db, null, 500000);
  return { cat, sub, e1, e2 };
}
const roundtrip = async (src: GastosDB) => parseBackup(JSON.stringify(await exportBackup(src)));
const queue = async (db: GastosDB) => (await db.sync_queue.orderBy("createdAt").toArray()).map((q) => `${q.entity}:${q.operation}`);

describe("respaldo: exportar -> restaurar", () => {
  it("reproduce todos los datos en un dispositivo vacío (incluye snapshots, borrados y presupuestos)", async () => {
    const { e1 } = await seed(a);
    const plan = await restoreBackup(b, await roundtrip(a));

    expect(planTotals(plan)).toEqual({ added: 7, updated: 0 }); // 1 cat + 1 sub + 1 fx + 2 gastos + 2 presupuestos
    expect(await b.expenses.get(e1.id)).toEqual(await a.expenses.get(e1.id));
    expect(await b.categories.toArray()).toEqual(await a.categories.toArray());
    expect(await b.budgets.toArray()).toEqual(await a.budgets.toArray());
    expect((await b.fx_rates.get("USD"))?.rateToBase).toBe(1670);
    expect((await b.expenses.toArray()).filter((e) => e.deletedAt !== null)).toHaveLength(1); // el tombstone viaja
  });

  it("encola lo restaurado respetando la jerarquía (el servidor converge) y los presupuestos también se encolan", async () => {
    await seed(a);
    await restoreBackup(b, await roundtrip(a));
    const ops = await queue(b);
    expect(ops.slice(0, 3)).toEqual(["category:create", "subcategory:create", "fx_rate:update"]);
    expect(ops.slice(3).sort()).toEqual(["budget:update", "budget:update", "expense:create", "expense:delete"]); // entre gastos el orden es indistinto
    expect((await b.sync_queue.toArray()).every((q) => q.syncStatus === "pending")).toBe(true);
  });

  it("es idempotente: restaurar dos veces no cambia datos ni agrega operaciones", async () => {
    await seed(a);
    const backup = await roundtrip(a);
    await restoreBackup(b, backup);
    const before = { q: await b.sync_queue.count(), e: await b.expenses.toArray() };
    const second = await restoreBackup(b, backup);
    expect(planTotals(second)).toEqual({ added: 0, updated: 0 });
    expect(second.skipped).toBeGreaterThan(0);
    expect(await b.sync_queue.count()).toBe(before.q);
    expect(await b.expenses.toArray()).toEqual(before.e);
  });

  it("restaurar sobre el mismo dispositivo no pisa cambios locales más nuevos (LWW)", async () => {
    const { e1 } = await seed(a);
    const backup = await roundtrip(a);
    await updateExpense(a, e1.id, { amount: 999 });
    const queueBefore = await a.sync_queue.count();
    await restoreBackup(a, backup);
    expect((await a.expenses.get(e1.id))?.amount).toBe(999);
    expect(await a.sync_queue.count()).toBe(queueBefore);
  });

  it("aplica un cambio más nuevo del respaldo sobre una copia vieja local", async () => {
    const { e1 } = await seed(a);
    await restoreBackup(b, await roundtrip(a));
    await updateExpense(a, e1.id, { amount: 300 });
    const plan = await restoreBackup(b, await roundtrip(a));
    expect(planTotals(plan).updated).toBe(1);
    expect((await b.expenses.get(e1.id))?.amount).toBe(300);
  });

  it("fusiona por nombre con una categoría local de distinto id y remapea gastos y presupuestos", async () => {
    const { e1 } = await seed(a);
    const local = await createCategory(b, "comida"); // mismo nombre, otro id
    const plan = await restoreBackup(b, await roundtrip(a));
    expect(plan.merged).toBeGreaterThanOrEqual(1);
    expect(await b.categories.filter((c) => c.deletedAt === null).count()).toBe(1);
    expect((await b.expenses.get(e1.id))?.categoryId).toBe(local.id);
    expect((await b.budgets.get(local.id))?.monthlyLimit).toBe(100000);
    const sub = await b.subcategories.toArray();
    expect(sub).toHaveLength(1);
    expect(sub[0]?.categoryId).toBe(local.id);
  });

  it("la vista previa no escribe nada", async () => {
    await seed(a);
    const plan = await previewRestore(b, await roundtrip(a));
    expect(planTotals(plan).added).toBe(7);
    expect(await b.expenses.count()).toBe(0);
    expect(await b.sync_queue.count()).toBe(0);
  });

  it("restaurar preserva la cotización memorizada más nueva", async () => {
    await seed(a);
    await restoreBackup(b, await roundtrip(a));
    await saveFxRate(b, "USD", 1700);
    await restoreBackup(b, await roundtrip(a));
    expect((await b.fx_rates.get("USD"))?.rateToBase).toBe(1700);
  });
});

describe("respaldo: archivos inválidos se rechazan sin escribir nada", () => {
  const valid = async () => JSON.parse(JSON.stringify(await exportBackup(await (async () => { await seed(a); return a; })())));

  it.each([
    ["no es JSON", "{oops", /JSON válido/],
    ["no es de esta app", JSON.stringify({ hola: 1 }), /respaldo válido/],
    ["versión desconocida", JSON.stringify({ app: "gastos-pwa", version: 99, exportedAt: "x", data: {} }), /respaldo válido/],
  ])("%s", (_n, text, re) => {
    expect(() => parseBackup(text as string)).toThrow(BackupError);
    expect(() => parseBackup(text as string)).toThrow(re as RegExp);
  });

  it("snapshot inconsistente", async () => {
    const f = await valid();
    f.data.expenses[0].baseAmountSnapshot = 1;
    expect(() => parseBackup(JSON.stringify(f))).toThrow(/inconsistente/);
  });

  it("monto negativo, moneda desconocida o fecha inválida", async () => {
    for (const patch of [{ amount: -5 }, { currency: "usd" }, { spentAt: "mañana" }]) {
      const f = await valid();
      Object.assign(f.data.expenses[0], patch);
      expect(() => parseBackup(JSON.stringify(f))).toThrow(BackupError);
    }
  });

  it("referencia rota: ninguna fila se escribe (atomicidad)", async () => {
    const f = await valid();
    f.data.expenses[0].categoryId = "00000000-0000-4000-8000-0000000000ff";
    f.data.expenses[0].subcategoryId = null;
    const backup = parseBackup(JSON.stringify(f));
    await expect(restoreBackup(b, backup)).rejects.toThrow(/categoría que no existe/);
    expect(await b.categories.count()).toBe(0);
    expect(await b.expenses.count()).toBe(0);
    expect(await b.sync_queue.count()).toBe(0);
  });
});

describe("restauración atómica", () => {
  it("si falla una escritura a mitad de camino, no queda nada a medias (ni datos ni cola)", async () => {
    await seed(a);
    const backup = await roundtrip(a);
    const spy = vi.spyOn(b.expenses, "put").mockRejectedValueOnce(new Error("disco lleno"));
    await expect(restoreBackup(b, backup)).rejects.toThrow();
    spy.mockRestore();
    expect(await b.categories.count()).toBe(0);
    expect(await b.subcategories.count()).toBe(0);
    expect(await b.sync_queue.count()).toBe(0);
    // y un reintento posterior funciona normalmente
    await restoreBackup(b, backup);
    expect(await b.expenses.count()).toBe(2);
  });
});

describe("presupuestos", () => {
  it("valida el límite y la categoría", async () => {
    await expect(setBudget(a, null, 0)).rejects.toBeInstanceOf(ValidationError);
    await expect(setBudget(a, null, Number.NaN)).rejects.toBeInstanceOf(ValidationError);
    await expect(setBudget(a, newId(), 10)).rejects.toBeInstanceOf(ValidationError);
    expect((await setBudget(a, null, 1234.567)).monthlyLimit).toBe(1234.57);
  });
});

describe("migración de IndexedDB v1 -> v2", () => {
  it("conserva gastos y cola al agregar la tabla budgets", async () => {
    const name = `upgrade-${newId()}`;
    const v1 = new Dexie(name);
    v1.version(1).stores({
      expenses: "id, spentAt, currency, categoryId, updatedAt, deletedAt",
      categories: "id, name, deletedAt",
      subcategories: "id, categoryId, deletedAt",
      fx_rates: "currency",
      sync_queue: "opId, syncStatus, createdAt, entityId",
    });
    await v1.table("expenses").add({ id: "e1", description: "viejo" });
    await v1.table("sync_queue").add({ opId: "o1", syncStatus: "pending", createdAt: "2026-01-01T00:00:00.000Z", entityId: "e1" });
    v1.close();

    const v2 = new GastosDB(name);
    await v2.open();
    expect(await v2.expenses.get("e1")).toMatchObject({ description: "viejo" });
    expect(await v2.sync_queue.count()).toBe(1);
    expect(await v2.budgets.count()).toBe(0);
    await v2.budgets.put({ id: "global", categoryId: null, monthlyLimit: 1, updatedAt: "2026-01-01T00:00:00.000Z" });
    expect(await v2.budgets.count()).toBe(1);
  });
});
