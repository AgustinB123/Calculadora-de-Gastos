import "fake-indexeddb/auto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { processSyncBody } from "@/sync/server";
import { createTestDb } from "@/sync/test-helpers";
import { exportBackup, parseBackup, restoreBackup } from "./backup";
import { GastosDB } from "./db";
import { createCategory, removeBudget, setBudget } from "./repo";
import { syncOnce } from "./sync-engine";

const server = await createTestDb();
let local: GastosDB;
let seen: { credentials?: RequestCredentials; headers?: HeadersInit } = {};

const fakeFetch: typeof fetch = async (_url, init) => {
  seen = { credentials: init?.credentials, headers: init?.headers };
  const result = await processSyncBody(server.db, server.userId, JSON.parse(String(init?.body)));
  return Response.json(result.body, { status: result.status });
};
const sync = () => syncOnce(local, { fetchImpl: fakeFetch });
const serverBudgets = () => server.db.select().from(schema.budgets).where(eq(schema.budgets.userId, server.userId));

beforeEach(async () => {
  await server.reset();
  local = new GastosDB(`budgets-${Math.random()}`);
});

describe("presupuestos: dispositivo → cola → servidor", () => {
  it("crear, modificar y quitar llegan al servidor (el borrado como tombstone) y la cola queda en 0", async () => {
    const cat = await createCategory(local, "Comida");
    await setBudget(local, null, 500000);
    await setBudget(local, cat.id, 120000);
    expect((await sync()).outcome).toBe("done");
    let rows = await serverBudgets();
    expect(rows.map((r) => [r.scope, r.monthlyLimit]).sort()).toEqual([["global", 500000], [cat.id, 120000]].sort());

    await setBudget(local, null, 650000);
    await removeBudget(local, cat.id);
    expect((await sync()).outcome).toBe("done");
    rows = await serverBudgets();
    expect(rows.find((r) => r.scope === "global")?.monthlyLimit).toBe(650000);
    expect(rows.find((r) => r.scope === cat.id)?.deletedAt).not.toBeNull();
    expect(await local.sync_queue.where("syncStatus").notEqual("synced").count()).toBe(0);
  });

  it("quitar deja tombstone local (no borra la fila) y es idempotente", async () => {
    await setBudget(local, null, 1000);
    await removeBudget(local, null);
    await removeBudget(local, null); // segunda vez: no encola otro borrado
    const row = await local.budgets.get("global");
    expect(row?.deletedAt).toBeTruthy();
    const ops = (await local.sync_queue.orderBy("createdAt").toArray()).map((q) => `${q.entity}:${q.operation}`);
    expect(ops).toEqual(["budget:update", "budget:delete"]);
    // y se puede volver a crear: el LWW lo deja vivo
    await setBudget(local, null, 2000);
    expect((await local.budgets.get("global"))?.deletedAt).toBeNull();
    await sync();
    expect((await serverBudgets())[0]).toMatchObject({ monthlyLimit: 2000, deletedAt: null });
  });

  it("la restauración de un respaldo con presupuestos los envía al servidor, y un tombstone restaurado no resucita", async () => {
    const src = new GastosDB(`src-${Math.random()}`);
    const cat = await createCategory(src, "Comida");
    await setBudget(src, null, 900000);
    await setBudget(src, cat.id, 50000);
    await removeBudget(src, cat.id);
    const backup = parseBackup(JSON.stringify(await exportBackup(src)));
    await restoreBackup(local, backup);
    expect((await sync()).outcome).toBe("done");
    const rows = await serverBudgets();
    expect(rows.find((r) => r.scope === "global")).toMatchObject({ monthlyLimit: 900000, deletedAt: null });
    expect(rows.find((r) => r.scope === cat.id)?.deletedAt).not.toBeNull();
  });

  it("el motor no manda credenciales manuales: usa la cookie de sesión del mismo origen", async () => {
    await setBudget(local, null, 1);
    await sync();
    expect(seen.credentials).toBe("same-origin");
    expect(JSON.stringify(seen.headers).toLowerCase()).not.toContain("authorization");
  });
});
