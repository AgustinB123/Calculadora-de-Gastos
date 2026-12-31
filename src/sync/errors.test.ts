import { describe, expect, it } from "vitest";
import { checkSchema } from "@/db/schema-check";
import { describeDbError } from "./errors";
import { syncOpSchema } from "./protocol";
import { applySyncOps, type SyncDb } from "./server";
import { createPartialDb, USER_A } from "./test-helpers";

describe("describeDbError", () => {
  const wrapped = (code: string, message: string) => Object.assign(new Error("Failed query"), { cause: Object.assign(new Error(message), { code }) });

  it("migraciones sin aplicar -> schema_outdated con pista accionable", () => {
    expect(describeDbError(wrapped("42P01", 'relation "entity_aliases" does not exist'))).toMatchObject({ kind: "schema_outdated", code: "42P01", message: expect.stringContaining("entity_aliases") });
    expect(describeDbError(wrapped("22P02", 'invalid input syntax for type uuid: "USD"')).hint).toMatch(/db:migrate/);
  });
  it("red -> db_unreachable; resto -> unknown con el mensaje real", () => {
    expect(describeDbError(new Error("connect ECONNREFUSED 127.0.0.1:1")).kind).toBe("db_unreachable");
    expect(describeDbError(new Error("Received network error or non-101 status code.")).kind).toBe("db_unreachable");
    // El Pool de Neon rechaza con un ErrorEvent (no Error) cuando no puede abrir el WebSocket.
    class ErrorEvent { type = "error"; }
    const event = describeDbError(new ErrorEvent());
    expect(event.kind).toBe("db_unreachable");
    expect(event.message).toMatch(/WebSocket/);
    expect(describeDbError(wrapped("XX000", "boom"))).toMatchObject({ kind: "unknown", code: "XX000", message: "boom" });
  });
});

describe("base con migraciones incompletas (causa raíz del 'Error interno')", () => {
  const T = "2026-01-01T00:00:00.000Z";
  const cid = "00000000-0000-4000-8000-000000000002";
  const ops = [
    { opId: "00000000-0000-4000-8000-000000000011", operation: "create", entity: "category", entityId: cid, createdAt: T, payload: { id: cid, name: "X", createdAt: T, updatedAt: T, deletedAt: null } },
    { opId: "00000000-0000-4000-8000-000000000012", operation: "update", entity: "fx_rate", entityId: "USD", createdAt: T, payload: { currency: "USD", rateToBase: 1670, updatedAt: T } },
  ].map((o) => syncOpSchema.parse(o));

  it("solo la 0000: category y fx_rate fallan y se diagnostican como schema_outdated (no como error genérico)", async () => {
    const db = (await createPartialDb(1)) as unknown as SyncDb;
    for (const op of ops) {
      const error = await applySyncOps(db, USER_A, [op]).then(() => null, (e: unknown) => e);
      expect(error, op.entity).not.toBeNull();
      expect(describeDbError(error).kind).toBe("schema_outdated");
    }
  });

  it("con todas las migraciones los mismos ops se aplican", async () => {
    const full = await createPartialDb(8);
    await full.client.exec(`insert into users(id,email,password_hash) values ('${USER_A}','a@example.com','!')`);
    const db = full as unknown as SyncDb;
    expect((await applySyncOps(db, USER_A, ops)).map((r) => r.status)).toEqual(["applied", "applied"]);
  });

  it("checkSchema lo detecta antes de sincronizar", async () => {
    const old = await checkSchema(await createPartialDb(1));
    expect(old.ok).toBe(false);
    expect(old.missingTables).toEqual(["entity_aliases", "users", "sessions", "rate_limits", "budgets", "custom_currencies", "shared_expenses", "shared_shares", "payment_proofs"]);
    expect(old.problems.join(" ")).toMatch(/entity_id es uuid.*0001/);

    const mid = await checkSchema(await createPartialDb(2));
    expect(mid.missingTables).toContain("entity_aliases");
    expect(mid.problems).toHaveLength(1);

    const beforeAuth = await checkSchema(await createPartialDb(3));
    expect(beforeAuth.ok).toBe(false);
    expect(beforeAuth.missingTables).toEqual(["users", "sessions", "rate_limits", "budgets", "custom_currencies", "shared_expenses", "shared_shares", "payment_proofs"]);
    expect(beforeAuth.problems.join(" ")).toMatch(/0003/);

    const beforeFriends = await checkSchema(await createPartialDb(4));
    expect(beforeFriends.ok).toBe(false);
    expect(beforeFriends.missingTables).toEqual(["custom_currencies", "shared_expenses", "shared_shares", "payment_proofs"]);
    expect(beforeFriends.problems.join(" ")).toMatch(/0004/);

    const beforeCobro = await checkSchema(await createPartialDb(5));
    expect(beforeCobro).toMatchObject({ ok: false, missingTables: [] });
    expect(beforeCobro.problems.join(" ")).toMatch(/0005/);

    const beforeRoles = await checkSchema(await createPartialDb(6));
    expect(beforeRoles).toMatchObject({ ok: false, missingTables: [] });
    expect(beforeRoles.problems.join(" ")).toMatch(/0006/);

    const beforeProfile = await checkSchema(await createPartialDb(7));
    expect(beforeProfile).toMatchObject({ ok: false, missingTables: [] });
    expect(beforeProfile.problems.join(" ")).toMatch(/0007/);

    expect(await checkSchema(await createPartialDb(8))).toEqual({ ok: true, missingTables: [], problems: [] });
  }, 180_000); // aplica las migraciones varias veces en Postgres embebido
});
