import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { compareSyncOps } from "@/domain";
import { GastosDB } from "./db";
import {
  createCategory,
  createExpense,
  createSubcategory,
  deleteExpense,
  loadRates,
  newId,
  saveFxRate,
  updateExpense,
  ValidationError,
} from "./repo";

let db: GastosDB;
beforeEach(() => {
  db = new GastosDB(`test-${newId()}`);
});

async function setup() {
  const cat = await createCategory(db, "Comida");
  const sub = await createSubcategory(db, cat.id, "Restaurante");
  return { cat, sub };
}
const base = { description: "Cena", currency: "USD", amount: 200, rateToBase: 1670, spentAt: "2026-01-05T12:00:00.000Z" } as const;

describe("gastos offline", () => {
  it("crea el gasto con snapshot, memoriza la cotización y encola en orden jerárquico", async () => {
    const { cat, sub } = await setup();
    const e = await createExpense(db, { ...base, categoryId: cat.id, subcategoryId: sub.id });

    expect(e).toMatchObject({ amount: 200, fxToBaseSnapshot: 1670, baseAmountSnapshot: 334000, deletedAt: null });
    expect((await loadRates(db)).USD?.rateToBase).toBe(1670);

    const queue = (await db.sync_queue.orderBy("createdAt").toArray());
    expect(queue.map((q) => `${q.entity}:${q.operation}`)).toEqual([
      "category:create",
      "subcategory:create",
      "expense:create",
      "fx_rate:update",
    ]);
    expect(queue.every((q) => q.syncStatus === "pending")).toBe(true);
    expect([...queue].reverse().sort(compareSyncOps).map((q) => q.entity)).toEqual(queue.map((q) => q.entity));
  });

  it("actualizar la cotización no altera gastos previos", async () => {
    const { cat } = await setup();
    const e = await createExpense(db, { ...base, categoryId: cat.id, subcategoryId: null });
    await saveFxRate(db, "USD", 1671);
    expect((await loadRates(db)).USD?.rateToBase).toBe(1671);
    expect(await db.expenses.get(e.id)).toMatchObject({ fxToBaseSnapshot: 1670, baseAmountSnapshot: 334000 });
  });

  it("editar el monto conserva la tasa; editar con tasa nueva la re-congela y no pisa la memoria", async () => {
    const { cat } = await setup();
    const e = await createExpense(db, { ...base, categoryId: cat.id, subcategoryId: null });
    await saveFxRate(db, "USD", 1700);

    const a = await updateExpense(db, e.id, { amount: 100 });
    expect(a).toMatchObject({ fxToBaseSnapshot: 1670, baseAmountSnapshot: 167000 });

    const b = await updateExpense(db, e.id, { rateToBase: 1671 });
    expect(b.baseAmountSnapshot).toBe(167100);
    expect((await loadRates(db)).USD?.rateToBase).toBe(1700);
    expect((await db.sync_queue.orderBy("createdAt").filter((q) => q.entity === "expense").toArray()).map((q) => q.operation)).toEqual([
      "create",
      "update",
      "update",
    ]);
  });

  it("soft-delete: conserva la fila con deletedAt y encola la baja", async () => {
    const { cat } = await setup();
    const e = await createExpense(db, { ...base, categoryId: cat.id, subcategoryId: null });
    await deleteExpense(db, e.id);
    const row = await db.expenses.get(e.id);
    expect(row?.deletedAt).not.toBeNull();
    const ops = await db.sync_queue.where("entityId").equals(e.id).toArray();
    expect(ops.map((q) => q.operation).sort()).toEqual(["create", "delete"]);
    await expect(updateExpense(db, e.id, { amount: 1 })).rejects.toBeInstanceOf(ValidationError);
  });

  it("categorías duplicadas devuelven la existente sin encolar de nuevo", async () => {
    const a = await createCategory(db, "Comida");
    const b = await createCategory(db, "  comida ");
    expect(b.id).toBe(a.id);
    expect(await db.sync_queue.count()).toBe(1);
  });

  it("valida entradas y rechaza subcategorías de otra categoría", async () => {
    const { cat, sub } = await setup();
    const other = await createCategory(db, "Ocio");
    await expect(createExpense(db, { ...base, categoryId: cat.id, subcategoryId: null, amount: 0 })).rejects.toBeInstanceOf(ValidationError);
    await expect(createExpense(db, { ...base, categoryId: cat.id, subcategoryId: null, rateToBase: 0 })).rejects.toBeInstanceOf(ValidationError);
    await expect(createExpense(db, { ...base, categoryId: other.id, subcategoryId: sub.id })).rejects.toBeInstanceOf(ValidationError);
    expect(await db.expenses.count()).toBe(0);
  });

  it("gasto en ARS no requiere cotización ni escribe fx_rates", async () => {
    const { cat } = await setup();
    const e = await createExpense(db, { ...base, currency: "ARS", rateToBase: Number.NaN, categoryId: cat.id, subcategoryId: null });
    expect(e.baseAmountSnapshot).toBe(200);
    expect(await db.fx_rates.count()).toBe(0);
  });
});
