import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pullData } from "@/sync/pull";
import { processSyncBody } from "@/sync/server";
import { createTestDb, USER_A } from "@/sync/test-helpers";
import { setQuotaState } from "./quota";
import { GastosDB } from "./db";
import { pullOnce } from "./pull";
import { createCategory, createExpense, createSubcategory, DEFAULT_CATEGORIES, deleteCategory, FALLBACK_CATEGORY, newId, seedDefaultCategories, setBudget, ValidationError } from "./repo";
import { getCachedSession, getSession, refreshSession, resetSessionForTests, logout } from "./session";
import { syncOnce } from "./sync-engine";

// Node no trae localStorage: se simula para el arranque rápido.
const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
});

const server = await createTestDb();
const asUser = (userId: string): typeof fetch =>
  (async (input, init) => {
    const url = new URL(String(input), "http://x");
    if (init?.method === "GET") return Response.json(await pullData(server.db, userId, url.searchParams.get("since")));
    const result = await processSyncBody(server.db, userId, JSON.parse(String(init?.body)));
    return Response.json(result.body, { status: result.status });
  }) as typeof fetch;
const device = () => new GastosDB(`cat-${newId()}`);
const push = (db: GastosDB) => syncOnce(db, { fetchImpl: asUser(USER_A) });
const spent = new Date().toISOString();
const input = (categoryId: string, description: string, subcategoryId: string | null = null) => ({ description, categoryId, subcategoryId, currency: "ARS", amount: 10, rateToBase: 1, spentAt: spent });

let local: GastosDB;
beforeEach(async () => {
  await server.reset();
  local = device();
  storage.clear();
  resetSessionForTests();
  setQuotaState(null);
});

describe("categorías por defecto", () => {
  it("se precargan 7 esenciales con colores distintos, una sola vez, y sincronizan", async () => {
    expect(await seedDefaultCategories(local)).toBe(DEFAULT_CATEGORIES.length);
    const cats = await local.categories.toArray();
    expect(cats.map((c) => c.name).sort()).toEqual([...DEFAULT_CATEGORIES].sort());
    expect(new Set(cats.map((c) => c.color)).size).toBe(cats.length);
    expect(cats.every((c) => /^#[0-9a-f]{6}$/.test(c.color ?? ""))).toBe(true);
    expect(await seedDefaultCategories(local)).toBe(0); // no se duplican
    expect(await push(local)).toMatchObject({ outcome: "done", rejected: 0 });
    expect((await pullData(server.db, USER_A, null)).categories).toHaveLength(DEFAULT_CATEGORIES.length);
  });

  it("no se vuelven a crear si el usuario las borró, ni si el dispositivo ya descargó las suyas", async () => {
    await seedDefaultCategories(local);
    await push(local);
    for (const c of await local.categories.toArray()) await deleteCategory(local, c.id).catch(() => undefined);
    expect(await seedDefaultCategories(local)).toBe(0);

    const fresh = device(); // dispositivo nuevo: baja lo suyo y después ya no precarga
    await pullOnce(fresh, { fetchImpl: asUser(USER_A) });
    expect(await seedDefaultCategories(fresh)).toBe(0);
  });
});

describe("borrar categorías sin perder gastos", () => {
  it("los gastos pasan a Otros (con sus datos), el detalle y el presupuesto se dan de baja, y todo sincroniza", async () => {
    const comida = await createCategory(local, "Comida");
    const sub = await createSubcategory(local, comida.id, "Restaurante");
    const e1 = await createExpense(local, input(comida.id, "Cena", sub.id));
    const e2 = await createExpense(local, input(comida.id, "Super"));
    await setBudget(local, comida.id, 5000);
    const before = await local.expenses.get(e1.id);
    await push(local);

    const { reassigned } = await deleteCategory(local, comida.id);
    expect(reassigned).toBe(2);
    const otros = (await local.categories.toArray()).find((c) => c.name === FALLBACK_CATEGORY && c.deletedAt === null)!;
    for (const id of [e1.id, e2.id]) expect(await local.expenses.get(id)).toMatchObject({ categoryId: otros.id, subcategoryId: null, deletedAt: null });
    expect(await local.expenses.get(e1.id)).toMatchObject({ amount: before!.amount, baseAmountSnapshot: before!.baseAmountSnapshot, description: "Cena" });
    expect((await local.categories.get(comida.id))?.deletedAt).not.toBeNull();
    expect((await local.subcategories.get(sub.id))?.deletedAt).not.toBeNull();
    expect((await local.budgets.get(comida.id))?.deletedAt).toBeTruthy();

    expect(await push(local)).toMatchObject({ outcome: "done", rejected: 0 });
    const serverSide = await pullData(server.db, USER_A, null);
    expect(serverSide.categories.find((c) => (c as { id: string }).id === comida.id)).toMatchObject({ deletedAt: expect.any(String) });
    expect(serverSide.expenses.filter((e) => (e as { categoryId: string }).categoryId === otros.id)).toHaveLength(2);
    expect(serverSide.quota.used).toBe(2); // reasignar no suma ni resta cupo

    // un dispositivo nuevo recupera los mismos gastos bajo "Otros"
    const fresh = device();
    await pullOnce(fresh, { fetchImpl: asUser(USER_A) });
    expect((await fresh.expenses.toArray()).every((e) => e.categoryId === otros.id)).toBe(true);
  });

  it("sin gastos se borra directo; Otros no se borra con gastos; categoría inexistente falla", async () => {
    const vacia = await createCategory(local, "Vacía");
    expect(await deleteCategory(local, vacia.id)).toEqual({ reassigned: 0 });
    expect(await local.categories.filter((c) => c.name === FALLBACK_CATEGORY).count()).toBe(0); // no se crea Otros sin necesidad

    const doomed = await createCategory(local, "Temporal");
    await createExpense(local, input(doomed.id, "x"));
    await deleteCategory(local, doomed.id);
    const otros = (await local.categories.toArray()).find((c) => c.name === FALLBACK_CATEGORY)!;
    await expect(deleteCategory(local, otros.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(deleteCategory(local, newId())).rejects.toThrow(/no existe/);
    await expect(deleteCategory(local, vacia.id)).rejects.toThrow(/no existe/); // ya borrada
  });
});

describe("arranque rápido con sesión persistente", () => {
  const me = (status: number, body: unknown = {}): typeof fetch => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("sin sesión recordada arranca en 'unknown' (splash); con sesión recordada entra directo en 'restoring' con el cupo guardado", async () => {
    expect(getSession()).toEqual({ status: "unknown" });
    resetSessionForTests();
    storage.set("gastos.session", "yo@x.com");
    storage.set("gastos.quota", JSON.stringify({ used: 12, limit: 200 }));
    expect(getSession()).toEqual({ status: "restoring", email: "yo@x.com" });
    expect(getSession()).toBe(getSession()); // snapshot estable
    const { getQuotaState } = await import("./quota");
    expect(getQuotaState()).toEqual({ used: 12, limit: 200 });
  });

  it("/me válido confirma la sesión y recuerda correo y cupo; no depende de la red para arrancar", async () => {
    storage.set("gastos.session", "yo@x.com");
    expect(getSession().status).toBe("restoring");
    await refreshSession(me(200, { user: { email: "yo@x.com" }, quota: { used: 3, limit: null } }));
    expect(getSession()).toEqual({ status: "user", email: "yo@x.com", role: "user" });
    expect(getCachedSession()).toBe("yo@x.com");
    expect(JSON.parse(storage.get("gastos.quota")!)).toEqual({ used: 3, limit: null });
  });

  it("401 (sesión vencida o cerrada): limpia la sesión recordada y pasa a anónimo sin exponer la cuenta", async () => {
    storage.set("gastos.session", "yo@x.com");
    storage.set("gastos.quota", JSON.stringify({ used: 1, limit: 200 }));
    expect(getSession().status).toBe("restoring");
    await refreshSession(me(401, { error: "unauthorized" }));
    expect(getSession()).toEqual({ status: "anonymous" });
    expect(getCachedSession()).toBeNull();
    expect(storage.has("gastos.quota")).toBe(false);
    resetSessionForTests();
    expect(getSession()).toEqual({ status: "unknown" }); // el próximo arranque ya no restaura nada
  });

  it("sin conexión se mantiene la cuenta recordada; cerrar sesión borra el recuerdo", async () => {
    storage.set("gastos.session", "yo@x.com");
    getSession();
    await refreshSession((async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch);
    expect(getSession()).toEqual({ status: "offline", email: "yo@x.com" });
    expect(getCachedSession()).toBe("yo@x.com");

    vi.stubGlobal("fetch", (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch);
    await logout();
    expect(getSession()).toEqual({ status: "anonymous" });
    expect(getCachedSession()).toBeNull();
    // sin sesión recordada y sin red: no hay cuenta que mostrar
    await refreshSession((async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch);
    expect(getSession()).toEqual({ status: "offline", email: null });
  });
});
