import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { registerCustomCurrencies } from "@/domain";
import { pullData } from "@/sync/pull";
import { processSyncBody } from "@/sync/server";
import { createTestDb, USER_A, USER_B } from "@/sync/test-helpers";
import { exportBackup, parseBackup, restoreBackup } from "./backup";
import { GastosDB } from "./db";
import { pullOnce } from "./pull";
import {
  archiveCustomCurrency,
  createCategory,
  createCustomCurrency,
  createExpense,
  newId,
  setCategoryColor,
  suggestCurrencyCode,
  updateExpense,
  ValidationError,
} from "./repo";
import { syncOnce } from "./sync-engine";

const server = await createTestDb();
const asUser = (userId: string): typeof fetch =>
  (async (input, init) => {
    const url = new URL(String(input), "http://x");
    if (init?.method === "GET") return Response.json(await pullData(server.db, userId, url.searchParams.get("since")));
    const result = await processSyncBody(server.db, userId, JSON.parse(String(init?.body)));
    return Response.json(result.body, { status: result.status });
  }) as typeof fetch;
const push = (db: GastosDB, userId = USER_A) => syncOnce(db, { fetchImpl: asUser(userId) });
const device = () => new GastosDB(`cur-${newId()}`);
const NEW = { code: "USDF", name: "Dólar físico", symbol: "US$", flag: "💵" };
const spent = new Date().toISOString();

let local: GastosDB;
beforeEach(async () => {
  await server.reset();
  registerCustomCurrencies([]);
  local = device();
});

describe("monedas personalizadas offline-first", () => {
  it("crear valida y se usa en gastos con su cotización recordada", async () => {
    await expect(createCustomCurrency(local, { ...NEW, code: "ab" })).rejects.toBeInstanceOf(ValidationError);
    await expect(createCustomCurrency(local, { ...NEW, code: "USD" })).rejects.toThrow(/integrada/);
    await expect(createCustomCurrency(local, { ...NEW, flag: "" })).rejects.toThrow();
    await createCustomCurrency(local, NEW);
    await expect(createCustomCurrency(local, NEW)).rejects.toThrow(/Ya tenés/);
    expect(suggestCurrencyCode("Dólar físico")).toBe("DOLARFISIC");

    const cat = await createCategory(local, "Viajes");
    const e = await createExpense(local, { description: "Hotel", categoryId: cat.id, subcategoryId: null, currency: "USDF", amount: 100, rateToBase: 1400, spentAt: spent });
    expect(e.baseAmountSnapshot).toBe(140000);
    expect((await local.fx_rates.get("USDF"))?.rateToBase).toBe(1400); // memoria de última cotización
  });

  it("eliminar = archivar: los gastos y sus snapshots quedan intactos, y no se puede usar en gastos nuevos", async () => {
    await createCustomCurrency(local, NEW);
    const cat = await createCategory(local, "Viajes");
    const old = await createExpense(local, { description: "Hotel", categoryId: cat.id, subcategoryId: null, currency: "USDF", amount: 100, rateToBase: 1400, spentAt: spent });
    await archiveCustomCurrency(local, "USDF");

    expect((await local.custom_currencies.get("USDF"))?.deletedAt).not.toBeNull();
    expect(await local.expenses.get(old.id)).toMatchObject({ currency: "USDF", amount: 100, fxToBaseSnapshot: 1400, baseAmountSnapshot: 140000, deletedAt: null });
    await expect(createExpense(local, { description: "Otro", categoryId: cat.id, subcategoryId: null, currency: "USDF", amount: 1, rateToBase: 1, spentAt: spent })).rejects.toThrow(/archivada/);
    // editar el gasto histórico (sin cambiar de moneda) sigue funcionando
    expect((await updateExpense(local, old.id, { description: "Hotel 2" })).currency).toBe("USDF");
    // reactivar con el mismo código
    await createCustomCurrency(local, { ...NEW, name: "Dólar billete" });
    expect(await local.custom_currencies.get("USDF")).toMatchObject({ name: "Dólar billete", deletedAt: null });
  });

  it("sincroniza con el servidor (moneda antes que cotización y gasto) y se recupera en otro dispositivo, también archivada", async () => {
    await createCustomCurrency(local, NEW);
    const cat = await createCategory(local, "Viajes");
    await createExpense(local, { description: "Hotel", categoryId: cat.id, subcategoryId: null, currency: "USDF", amount: 100, rateToBase: 1400, spentAt: spent });
    await archiveCustomCurrency(local, "USDF");
    const report = await push(local);
    expect(report).toMatchObject({ outcome: "done", rejected: 0 });

    const fresh = device();
    await pullOnce(fresh, { fetchImpl: asUser(USER_A) });
    expect(await fresh.custom_currencies.toArray()).toMatchObject([{ code: "USDF", name: "Dólar físico", flag: "💵", deletedAt: expect.any(String) }]);
    expect(await fresh.expenses.toArray()).toMatchObject([{ currency: "USDF", fxToBaseSnapshot: 1400 }]);
    expect((await fresh.fx_rates.get("USDF"))?.rateToBase).toBe(1400);
  });

  it("el servidor rechaza gastos/cotizaciones de una moneda personalizada que no existe y no mezcla usuarios", async () => {
    const cat = await createCategory(local, "X");
    await createCustomCurrency(local, NEW);
    await createExpense(local, { description: "Hotel", categoryId: cat.id, subcategoryId: null, currency: "USDF", amount: 1, rateToBase: 10, spentAt: spent });
    await push(local, USER_A);
    // otro usuario con la misma operación pero sin haber creado la moneda
    const other = device();
    const c2 = await createCategory(other, "X");
    await other.expenses.add({ ...(await local.expenses.toArray())[0]!, id: newId(), categoryId: c2.id });
    await other.sync_queue.add({ opId: newId(), entity: "expense", entityId: (await other.expenses.toArray())[0]!.id, operation: "create", payload: (await other.expenses.toArray())[0]!, syncStatus: "pending", retryCount: 0, createdAt: new Date().toISOString(), lastError: null });
    const r = await push(other, USER_B);
    expect(r.rejected).toBe(1);
    expect((await other.sync_queue.where("syncStatus").equals("error").toArray())[0]?.lastError).toMatch(/moneda personalizada/);
    expect(await pullData(server.db, USER_B, null).then((d) => d.customCurrencies)).toEqual([]);
  });

  it("el respaldo JSON incluye las monedas personalizadas y las restaura", async () => {
    await createCustomCurrency(local, NEW);
    const backup = parseBackup(JSON.stringify(await exportBackup(local)));
    expect(backup.data.customCurrencies).toHaveLength(1);
    const fresh = device();
    await restoreBackup(fresh, backup);
    expect(await fresh.custom_currencies.get("USDF")).toMatchObject({ name: "Dólar físico" });
    // respaldos anteriores (sin el campo) siguen siendo válidos
    const legacy = JSON.parse(JSON.stringify(backup));
    delete legacy.data.customCurrencies;
    expect(parseBackup(JSON.stringify(legacy)).data.customCurrencies).toEqual([]);
  });
});

describe("color de categorías", () => {
  it("se asigna automáticamente, es distinto entre categorías, se puede cambiar y sincroniza", async () => {
    const a = await createCategory(local, "Comida");
    const b = await createCategory(local, "Transporte");
    expect(a.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(b.color).not.toBe(a.color);
    await expect(setCategoryColor(local, a.id, "#ff0000")).rejects.toThrow(/Color/);
    const changed = await setCategoryColor(local, a.id, "#a8c4e8");
    expect(changed.color).toBe("#a8c4e8");
    await push(local);
    const fresh = device();
    await pullOnce(fresh, { fetchImpl: asUser(USER_A) });
    expect((await fresh.categories.toArray()).map((c) => c.color).sort()).toEqual([b.color, "#a8c4e8"].sort());
  });
});
