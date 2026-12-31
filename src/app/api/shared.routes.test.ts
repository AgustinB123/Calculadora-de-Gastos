import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/sync/test-helpers";

const ctx = await createTestDb();
vi.mock("@/db", () => ({ createSyncDb: () => ({ db: ctx.db, close: async () => undefined }), getDb: () => ctx.db }));

const { POST: register } = await import("./auth/register/route");
const shared = await import("./shared/route");
const sharedItem = await import("./shared/[id]/route");
const share = await import("./shared/shares/[shareId]/route");
const proof = await import("./shared/shares/[shareId]/proof/route");
const search = await import("./users/search/route");

const HOST = "gastos.example.com";
const ORIGIN = `https://${HOST}`;
const env = { ...process.env };
beforeAll(() => void Object.assign(process.env, { DATABASE_URL: "postgres://fake", AUTH_SECRET: "s".repeat(40), NODE_ENV: "production" }));
afterAll(() => void Object.assign(process.env, env));
beforeEach(async () => {
  await ctx.reset();
  await ctx.client.exec("delete from users where id <> '00000000-0000-0000-0000-000000000000'");
});

const req = (path: string, init: { method?: string; cookie?: string; json?: unknown; bytes?: Uint8Array; type?: string; origin?: string | null } = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers: {
      host: HOST,
      ...(init.origin === null ? {} : { origin: init.origin ?? ORIGIN }),
      ...(init.cookie ? { cookie: init.cookie } : {}),
      ...(init.json !== undefined ? { "content-type": "application/json" } : {}),
      ...(init.bytes ? { "content-type": init.type ?? "image/jpeg" } : {}),
    },
    body: init.json !== undefined ? JSON.stringify(init.json) : init.bytes ? (init.bytes as unknown as BodyInit) : undefined,
  });
const signup = async (email: string) => {
  const r = await register(new Request(`${ORIGIN}/api/auth/register`, { method: "POST", headers: { host: HOST, origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ email, password: "una-clave-larga-123" }) }));
  expect(r.status).toBe(200);
  return { cookie: (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "", id: ((await ctx.client.query<{ id: string }>("select id from users where email=$1", [email])).rows[0] as { id: string }).id };
};
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9, 9]);
const ctxOf = <T extends object>(params: T) => ({ params: Promise.resolve(params) });

describe("rutas de gastos compartidos", () => {
  it("sin sesión: 401 en todo y nada expuesto", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    for (const r of [
      await shared.GET(req("/api/shared")),
      await shared.POST(req("/api/shared", { method: "POST", json: {} })),
      await sharedItem.DELETE(req(`/api/shared/${id}`, { method: "DELETE" }), ctxOf({ id })),
      await share.POST(req(`/api/shared/shares/${id}`, { method: "POST", json: { action: "confirm" } }), ctxOf({ shareId: id })),
      await proof.GET(req(`/api/shared/shares/${id}/proof`), ctxOf({ shareId: id })),
      await proof.PUT(req(`/api/shared/shares/${id}/proof`, { method: "PUT", bytes: JPEG }), ctxOf({ shareId: id })),
      await search.GET(req("/api/users/search?q=amigo")),
    ]) {
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({ error: "unauthorized" });
    }
  });

  it("flujo completo por HTTP: crear, avisar pago con comprobante, ver y aprobar; un tercero no ve nada", async () => {
    const ana = await signup("ana@x.com");
    const beto = await signup("beto@x.com");
    const caro = await signup("caro@x.com");

    const found = await (await search.GET(req("/api/users/search?q=bet", { cookie: ana.cookie }))).json();
    expect(found.users).toEqual([{ id: beto.id, email: "beto@x.com", firstName: "-", lastName: "-" }]);
    expect((await (await search.GET(req("/api/users/search?q=be", { cookie: ana.cookie }))).json()).users).toEqual([]);

    const created = await shared.POST(req("/api/shared", { method: "POST", cookie: ana.cookie, json: { description: "Cena", totalAmount: 90, currency: "ARS", paymentInfo: "ana.alias", mode: "equal", includeSelf: true, participants: [{ userId: beto.id }, { userId: caro.id }] } }));
    expect(created.status).toBe(201);

    const owed = (await (await shared.GET(req("/api/shared", { cookie: beto.cookie }))).json()).owed;
    expect(owed).toMatchObject([{ creatorEmail: "ana@x.com", amount: 30, paymentInfo: "ana.alias", status: "pending" }]);
    const shareId = owed[0].shareId as string;

    // Caro (participante de otra parte) no puede tocar la parte de Beto; un extraño tampoco
    const dave = await signup("dave@x.com");
    for (const who of [caro, dave]) {
      expect((await share.POST(req(`/api/shared/shares/${shareId}`, { method: "POST", cookie: who.cookie, json: { action: "mark_paid" } }), ctxOf({ shareId }))).status).toBe(404);
      expect((await proof.GET(req(`/api/shared/shares/${shareId}/proof`, { cookie: who.cookie }), ctxOf({ shareId }))).status).toBe(404);
    }

    // Comprobante: tipo falso rechazado; imagen válida aceptada; se sirve inerte
    expect((await proof.PUT(req(`/api/shared/shares/${shareId}/proof`, { method: "PUT", cookie: beto.cookie, bytes: new TextEncoder().encode("<html>") }), ctxOf({ shareId }))).status).toBe(415);
    expect((await proof.PUT(req(`/api/shared/shares/${shareId}/proof`, { method: "PUT", cookie: beto.cookie, bytes: new Uint8Array(2 * 1024 * 1024 + 1).fill(0xff) }), ctxOf({ shareId }))).status).toBe(413);
    expect((await proof.PUT(req(`/api/shared/shares/${shareId}/proof`, { method: "PUT", cookie: beto.cookie, bytes: JPEG }), ctxOf({ shareId }))).status).toBe(200);
    expect((await share.POST(req(`/api/shared/shares/${shareId}`, { method: "POST", cookie: beto.cookie, json: { action: "mark_paid" } }), ctxOf({ shareId }))).status).toBe(200);

    const forCreditor = (await (await shared.GET(req("/api/shared", { cookie: ana.cookie }))).json()).created[0].shares.find((s: { shareId: string }) => s.shareId === shareId);
    expect(forCreditor).toMatchObject({ status: "marked_paid", hasProof: true, debtorEmail: "beto@x.com" });

    const img = await proof.GET(req(`/api/shared/shares/${shareId}/proof`, { cookie: ana.cookie }), ctxOf({ shareId }));
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/jpeg");
    expect(img.headers.get("x-content-type-options")).toBe("nosniff");
    expect(img.headers.get("cache-control")).toBe("private, no-store");
    expect([...new Uint8Array(await img.arrayBuffer())]).toEqual([...JPEG]);

    // el deudor no se aprueba solo; el acreedor sí
    expect((await share.POST(req(`/api/shared/shares/${shareId}`, { method: "POST", cookie: beto.cookie, json: { action: "confirm" } }), ctxOf({ shareId }))).status).toBe(404);
    expect((await share.POST(req(`/api/shared/shares/${shareId}`, { method: "POST", cookie: ana.cookie, json: { action: "confirm" } }), ctxOf({ shareId }))).status).toBe(200);
    expect((await (await shared.GET(req("/api/shared", { cookie: beto.cookie }))).json()).owed[0].status).toBe("paid");

    // origen ajeno bloqueado en operaciones que escriben
    expect((await share.POST(req(`/api/shared/shares/${shareId}`, { method: "POST", cookie: ana.cookie, origin: "https://evil.example", json: { action: "reject" } }), ctxOf({ shareId }))).status).toBe(403);
    // un tercero no ve ni el gasto
    expect(await (await shared.GET(req("/api/shared", { cookie: dave.cookie }))).json()).toEqual({ created: [], owed: [] });
  });

  it("cobro: moneda del alias, aclaración y cotizaciones; solo el creador edita y todos ven los mismos números", async () => {
    const ana = await signup("ana@x.com");
    const beto = await signup("beto@x.com");
    const caro = await signup("caro@x.com");
    const created = await (await shared.POST(req("/api/shared", { method: "POST", cookie: ana.cookie, json: { description: "Hotel", totalAmount: 100, currency: "USD", paymentInfo: "ana.alias", paymentCurrency: "ARS", paymentNote: "Transferir al cambio del día", rates: { USD: 1250 }, mode: "equal", includeSelf: true, participants: [{ userId: beto.id }] } }))).json();
    const id = created.id as string;
    const seen = async (who: typeof beto) => (await (await shared.GET(req("/api/shared", { cookie: who.cookie }))).json()).owed[0];
    expect(await seen(beto)).toMatchObject({ amount: 50, currency: "USD", paymentCurrency: "ARS", paymentNote: "Transferir al cambio del día", rates: { USD: 1250 } });

    const patch = (who: typeof ana, json: unknown, origin?: string) => sharedItem.PATCH(req(`/api/shared/${id}`, { method: "PATCH", cookie: who.cookie, json, ...(origin ? { origin } : {}) }), ctxOf({ id }));
    expect((await patch(beto, { rates: { USD: 1 } })).status).toBe(403);
    expect((await patch(caro, { paymentNote: "x" })).status).toBe(404);
    expect((await patch(ana, { rates: { USD: 0 } })).status).toBe(400);
    expect((await patch(ana, { rates: { USD: 1300, BRL: 240 } }, "https://evil.example")).status).toBe(403);
    expect((await patch(ana, { rates: { USD: 1300, BRL: 240 }, paymentNote: "Cambio acordado" })).status).toBe(200);
    expect(await seen(beto)).toMatchObject({ amount: 50, paymentNote: "Cambio acordado", rates: { USD: 1300, BRL: 240 } });

    const shareId = (await seen(beto)).shareId as string;
    await share.POST(req(`/api/shared/shares/${shareId}`, { method: "POST", cookie: beto.cookie, json: { action: "mark_paid" } }), ctxOf({ shareId }));
    await share.POST(req(`/api/shared/shares/${shareId}`, { method: "POST", cookie: ana.cookie, json: { action: "confirm" } }), ctxOf({ shareId }));
    expect((await patch(ana, { rates: { USD: 1 } })).status).toBe(409); // todo saldado: el snapshot queda congelado
  });
});
