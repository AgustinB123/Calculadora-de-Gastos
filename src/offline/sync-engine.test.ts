import "fake-indexeddb/auto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { processSyncBody } from "@/sync/server";
import { createTestDb } from "@/sync/test-helpers";
import { GastosDB } from "./db";
import { createCategory, createExpense, createSubcategory, newId } from "./repo";
import { backoffMs, MAX_RETRIES, requeueErrors, syncOnce } from "./sync-engine";

const server = await createTestDb();
let local: GastosDB;
let clock: number;
let calls: number;

type Mode = "ok" | "network" | "lost-response" | "unauthorized" | "not-configured";
let mode: Mode;

/** fetch que habla directo con el núcleo del servidor (mismo código que /api/sync, sin HTTP). */
const fakeFetch: typeof fetch = async (_url, init) => {
  calls++;
  if (mode === "network") throw new TypeError("fetch failed");
  if (mode === "unauthorized") return new Response("{}", { status: 401 });
  if (mode === "not-configured") return Response.json({ error: "not_configured" }, { status: 503 });
  const result = await processSyncBody(server.db, server.userId, JSON.parse(String(init?.body)));
  if (mode === "lost-response") {
    mode = "ok"; // la próxima vez la red anda
    throw new TypeError("connection reset");
  }
  return Response.json(result.body, { status: result.status });
};
const run = (extra: { batchSize?: number } = {}) => syncOnce(local, { fetchImpl: fakeFetch, now: () => clock, ...extra });

beforeEach(async () => {
  await server.reset();
  local = new GastosDB(`sync-${newId()}`);
  clock = Date.now();
  calls = 0;
  mode = "ok";
});

async function seed(n = 1) {
  const cat = await createCategory(local, "Comida");
  const sub = await createSubcategory(local, cat.id, "Restaurante");
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const e = await createExpense(local, {
      description: `Gasto ${i}`, categoryId: cat.id, subcategoryId: sub.id, currency: "USD",
      amount: 10 + i, rateToBase: 1670, spentAt: "2026-01-05T12:00:00.000Z",
    });
    ids.push(e.id);
  }
  return { cat, sub, ids };
}
const statuses = async () => (await local.sync_queue.toArray()).map((q) => q.syncStatus);

describe("motor de sync del cliente", () => {
  it("pending -> synced contra el servidor real, y una segunda corrida no reenvía nada", async () => {
    await seed();
    expect(await statuses()).toEqual(["pending", "pending", "pending", "pending"]);

    const report = await run();
    expect(report).toMatchObject({ outcome: "done", sent: 4, synced: 4, rejected: 0, retried: 0 });
    expect(new Set(await statuses())).toEqual(new Set(["synced"]));
    expect(await server.db.select().from(schema.expenses)).toHaveLength(1);
    expect(await server.db.select().from(schema.fxRates)).toHaveLength(1);

    expect((await run()).outcome).toBe("idle");
    expect(calls).toBe(1);
  });

  it("sin red: sigue pending con backoff; no reintenta antes de tiempo y luego sincroniza sin duplicar", async () => {
    await seed();
    mode = "network";
    expect(await run()).toMatchObject({ outcome: "offline", retried: 4, synced: 0 });
    const items = await local.sync_queue.toArray();
    expect(items.every((q) => q.syncStatus === "pending" && q.retryCount === 1 && !!q.nextAttemptAt)).toBe(true);

    expect((await run()).outcome).toBe("idle"); // aún dentro del backoff
    expect(calls).toBe(1);

    mode = "ok";
    clock += backoffMs(1) + 1;
    expect(await run()).toMatchObject({ outcome: "done", synced: 4 });
    expect(await server.db.select().from(schema.expenses)).toHaveLength(1);
  });

  it("agota reintentos -> error; requeueErrors permite volver a intentar", async () => {
    await seed();
    mode = "network";
    for (let i = 0; i < MAX_RETRIES; i++) {
      await run();
      clock += 10 * 60 * 1000;
    }
    expect(new Set(await statuses())).toEqual(new Set(["error"]));
    expect((await local.sync_queue.toArray())[0]?.lastError).toMatch(/agotados/);

    expect(await requeueErrors(local)).toBe(4);
    mode = "ok";
    expect(await run()).toMatchObject({ outcome: "done", synced: 4 });
  });

  it("respuesta perdida (el servidor aplicó pero el cliente no lo supo): reintento sin duplicados", async () => {
    await seed();
    mode = "lost-response";
    expect((await run()).outcome).toBe("offline");
    expect(await server.db.select().from(schema.expenses)).toHaveLength(1); // ya aplicado en el servidor

    clock += backoffMs(1) + 1;
    expect(await run()).toMatchObject({ outcome: "done", synced: 4 });
    expect(await server.db.select().from(schema.expenses)).toHaveLength(1);
    expect(await server.db.select().from(schema.syncQueue)).toHaveLength(4);
  });

  it("una operación rechazada queda en error con su motivo y no frena al resto", async () => {
    const { ids } = await seed(2);
    const second = (await local.sync_queue.toArray()).find((q) => q.entityId === ids[1] && q.entity === "expense");
    await local.sync_queue.update(second!.opId, { payload: { ...(second!.payload as object), baseAmountSnapshot: 1 } });

    const report = await run();
    expect(report).toMatchObject({ sent: 5, rejected: 1, synced: 4 });
    const failed = await local.sync_queue.where("syncStatus").equals("error").toArray();
    expect(failed).toHaveLength(1);
    expect(failed[0]?.lastError).toMatch(/inconsistente/);
    expect(await server.db.select().from(schema.expenses).where(eq(schema.expenses.id, ids[0]!))).toHaveLength(1);
  });

  it("401: outcome auth, la cola queda intacta y no consume reintentos", async () => {
    await seed();
    mode = "unauthorized";
    expect((await run()).outcome).toBe("auth");
    expect((await local.sync_queue.toArray()).every((q) => q.syncStatus === "pending" && q.retryCount === 0)).toBe(true);
  });

  it("503 not_configured: no consume reintentos", async () => {
    await seed();
    mode = "not-configured";
    expect((await run()).outcome).toBe("not_configured");
    expect((await local.sync_queue.toArray()).every((q) => q.retryCount === 0)).toBe(true);
  });

  it("envía por lotes respetando la jerarquía entre lotes", async () => {
    await seed(60);
    const report = await run({ batchSize: 25 });
    expect(report).toMatchObject({ outcome: "done", sent: 63, synced: 63, rejected: 0 });
    expect(calls).toBe(3);
    expect(await server.db.select().from(schema.expenses)).toHaveLength(60);
  });

  it("edición y borrado posteriores también se sincronizan (LWW + soft-delete)", async () => {
    const { ids } = await seed();
    await run();
    const { updateExpense, deleteExpense } = await import("./repo");
    await updateExpense(local, ids[0]!, { amount: 99 });
    await deleteExpense(local, ids[0]!);
    expect(await run()).toMatchObject({ outcome: "done", synced: 2 });
    const [row] = await server.db.select().from(schema.expenses);
    expect(row).toMatchObject({ amount: 99 });
    expect(row?.deletedAt).not.toBeNull();
  });
});

describe("backoffMs", () => {
  it("crece exponencialmente con tope de 5 minutos", () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([2000, 4000, 8000, 16000]);
    expect(backoffMs(20)).toBe(300000);
  });
});

