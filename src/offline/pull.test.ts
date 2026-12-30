import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pullData } from "@/sync/pull";
import { processSyncBody } from "@/sync/server";
import { createTestDb, USER_A, USER_B } from "@/sync/test-helpers";
import { clearOwner, setOwner } from "./account";
import { GastosDB } from "./db";
import { pullOnce } from "./pull";
import { setBudget, createCategory, createExpense, deleteExpense, newId } from "./repo";
import { syncOnce } from "./sync-engine";

// Node no trae localStorage: se simula para la marca de "dueño del dispositivo".
const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
});

const server = await createTestDb();
let local: GastosDB;

/** fetch que habla con el núcleo del servidor como `userId` (mismo código que GET/POST /api/sync, sin HTTP). */
const asUser = (userId: string, opts: { limit?: number } = {}): typeof fetch =>
  (async (input, init) => {
    const url = new URL(String(input), "http://x");
    if (init?.method === "GET") return Response.json(await pullData(server.db, userId, url.searchParams.get("since"), opts.limit));
    const result = await processSyncBody(server.db, userId, JSON.parse(String(init?.body)));
    return Response.json(result.body, { status: result.status });
  }) as typeof fetch;

const newDevice = () => new GastosDB(`pull-${newId()}`);
const push = (db: GastosDB, userId: string) => syncOnce(db, { fetchImpl: asUser(userId) });

beforeEach(async () => {
  await server.reset();
  clearOwner();
  local = newDevice();
});

describe("pull (descarga desde la nube)", () => {
  it("un dispositivo nuevo / navegador limpio recupera todos los gastos, categorías y presupuestos", async () => {
    const cat = await createCategory(local, "Comida");
    await createExpense(local, { description: "Cena", categoryId: cat.id, subcategoryId: null, currency: "ARS", amount: 100, rateToBase: 1, spentAt: new Date().toISOString() });
    await createExpense(local, { description: "Taxi", categoryId: cat.id, subcategoryId: null, currency: "ARS", amount: 50, rateToBase: 1, spentAt: new Date().toISOString() });
    await setBudget(local, null, 5000);
    expect((await push(local, USER_A)).outcome).toBe("done");

    const fresh = newDevice(); // IndexedDB vacío
    expect(await fresh.expenses.count()).toBe(0);
    const report = await pullOnce(fresh, { fetchImpl: asUser(USER_A) });
    expect(report).toMatchObject({ outcome: "done", quota: { used: 2, limit: 200 } });
    expect((await fresh.expenses.toArray()).map((e) => e.description).sort()).toEqual(["Cena", "Taxi"]);
    expect((await fresh.categories.toArray()).map((c) => c.name)).toEqual(["Comida"]);
    expect(await fresh.budgets.toArray()).toMatchObject([{ id: "global", monthlyLimit: 5000 }]);
    expect(await fresh.sync_queue.count()).toBe(0); // bajar no genera operaciones de subida

    const again = await pullOnce(fresh, { fetchImpl: asUser(USER_A) }); // idempotente
    expect(again).toMatchObject({ added: 0, updated: 0 });
  });

  it("aislamiento: un usuario nunca descarga filas de otro", async () => {
    const other = newDevice();
    const c = await createCategory(other, "Secreto");
    await createExpense(other, { description: "Ajeno", categoryId: c.id, subcategoryId: null, currency: "ARS", amount: 1, rateToBase: 1, spentAt: new Date().toISOString() });
    await push(other, USER_B);

    const mine = await createCategory(local, "Mía");
    await createExpense(local, { description: "Propio", categoryId: mine.id, subcategoryId: null, currency: "ARS", amount: 2, rateToBase: 1, spentAt: new Date().toISOString() });
    await push(local, USER_A);

    const fresh = newDevice();
    await pullOnce(fresh, { fetchImpl: asUser(USER_A) });
    expect((await fresh.expenses.toArray()).map((e) => e.description)).toEqual(["Propio"]);
    expect((await fresh.categories.toArray()).map((x) => x.name)).toEqual(["Mía"]);
  });

  it("no pisa cambios locales sin enviar y aplica borrados hechos en otro dispositivo", async () => {
    const cat = await createCategory(local, "Comida");
    const e1 = await createExpense(local, { description: "Original", categoryId: cat.id, subcategoryId: null, currency: "ARS", amount: 10, rateToBase: 1, spentAt: new Date().toISOString() });
    const e2 = await createExpense(local, { description: "Para borrar", categoryId: cat.id, subcategoryId: null, currency: "ARS", amount: 10, rateToBase: 1, spentAt: new Date().toISOString() });
    await push(local, USER_A);

    const phone = newDevice();
    await pullOnce(phone, { fetchImpl: asUser(USER_A) });
    await deleteExpense(phone, e2.id);
    await push(phone, USER_A);

    // `local` edita e1 sin conexión (pendiente) y luego baja de la nube.
    await local.expenses.update(e1.id, { description: "Editado offline", updatedAt: new Date(Date.now() + 5000).toISOString() });
    await local.sync_queue.add({ opId: newId(), entity: "expense", entityId: e1.id, operation: "update", payload: {}, syncStatus: "pending", retryCount: 0, createdAt: new Date().toISOString(), lastError: null });

    const report = await pullOnce(local, { fetchImpl: asUser(USER_A) });
    expect(report.outcome).toBe("done");
    expect((await local.expenses.get(e1.id))?.description).toBe("Editado offline");
    expect((await local.expenses.get(e2.id))?.deletedAt).not.toBeNull(); // el borrado llegó
  });

  it("pagina con ?since= cuando hay más gastos que el tope por página", async () => {
    const cat = await createCategory(local, "Comida");
    for (let i = 0; i < 5; i++) {
      await createExpense(local, { description: `G${i}`, categoryId: cat.id, subcategoryId: null, currency: "ARS", amount: 1 + i, rateToBase: 1, spentAt: new Date().toISOString() });
    }
    await push(local, USER_A);
    const fresh = newDevice();
    const report = await pullOnce(fresh, { fetchImpl: asUser(USER_A, { limit: 2 }) });
    expect(report.outcome).toBe("done");
    expect(await fresh.expenses.count()).toBe(5);
  });

  it("sin sesión (401) no guarda nada; con datos de otra cuenta en el dispositivo no descarga", async () => {
    const cat = await createCategory(local, "Comida");
    await createExpense(local, { description: "X", categoryId: cat.id, subcategoryId: null, currency: "ARS", amount: 1, rateToBase: 1, spentAt: new Date().toISOString() });
    await push(local, USER_A);

    const fresh = newDevice();
    const unauthorized = (async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })) as unknown as typeof fetch;
    expect(await pullOnce(fresh, { fetchImpl: unauthorized })).toMatchObject({ outcome: "auth" });
    expect(await fresh.expenses.count()).toBe(0);

    setOwner("otra@x.com");
    expect(await pullOnce(fresh, { fetchImpl: asUser(USER_A), email: "yo@x.com" })).toMatchObject({ outcome: "conflict" });
    expect(await fresh.expenses.count()).toBe(0);
    const offline = (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch;
    expect(await pullOnce(fresh, { fetchImpl: offline })).toMatchObject({ outcome: "offline" });
  });

  it("unifica por nombre la categoría del servidor con una local equivalente (sin duplicados)", async () => {
    const remote = newDevice();
    const rc = await createCategory(remote, "Comida");
    await createExpense(remote, { description: "Del celular", categoryId: rc.id, subcategoryId: null, currency: "ARS", amount: 1, rateToBase: 1, spentAt: new Date().toISOString() });
    await push(remote, USER_A);

    const own = await createCategory(local, "comida"); // misma categoría creada aparte en este dispositivo
    await pullOnce(local, { fetchImpl: asUser(USER_A) });
    expect((await local.categories.toArray()).map((c) => c.id)).toEqual([own.id]);
    expect((await local.expenses.toArray())[0]?.categoryId).toBe(own.id);
  });
});
