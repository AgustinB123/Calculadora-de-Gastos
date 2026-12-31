import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/sync/test-helpers";

const ctx = await createTestDb();
// Las rutas usan el Pool de Neon (WebSocket): en el test se sustituye por PGlite, con el mismo SQL y migraciones reales.
vi.mock("@/db", () => ({ createSyncDb: () => ({ db: ctx.db, close: async () => undefined }), getDb: () => ctx.db }));

const { POST: register } = await import("./auth/register/route");
const { POST: login } = await import("./auth/login/route");
const { POST: logout } = await import("./auth/logout/route");
const { GET: me } = await import("./auth/me/route");
const { POST: sync, GET: pull } = await import("./sync/route");

const HOST = "gastos.example.com";
const ORIGIN = `https://${HOST}`;
const env = { ...process.env };
beforeAll(() => {
  Object.assign(process.env, { DATABASE_URL: "postgres://fake", AUTH_SECRET: "s".repeat(40), NODE_ENV: "production" });
});
afterAll(() => void Object.assign(process.env, env));
beforeEach(async () => {
  await ctx.reset();
  await ctx.client.exec("delete from users where id <> '00000000-0000-0000-0000-000000000000'");
});

const call = (handler: (r: Request) => Promise<Response>, path: string, opts: { method?: string; body?: unknown; headers?: Record<string, string>; cookie?: string; origin?: string | null } = {}) =>
  handler(
    new Request(`${ORIGIN}${path}`, {
      method: opts.method ?? "POST",
      headers: {
        host: HOST,
        "content-type": "application/json",
        ...(opts.origin === null ? {} : { origin: opts.origin ?? ORIGIN }),
        ...(opts.cookie ? { cookie: opts.cookie } : {}),
        ...opts.headers,
      },
      body: opts.method === "GET" ? undefined : JSON.stringify(opts.body ?? {}),
    }),
  );
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
const PASS = "una-clave-larga-123";
const signup = async (email: string) => {
  const r = await call(register, "/api/auth/register", { body: { email, password: PASS } });
  expect(r.status, email).toBe(200);
  return r;
};

const T = "2026-01-01T00:00:00.000Z";
const catOp = (id: string, opId: string, name: string) => ({ opId, operation: "create", entity: "category", entityId: id, createdAt: T, payload: { id, name, createdAt: T, updatedAt: T, deletedAt: null } });

describe("rutas de autenticación", () => {
  it("registro → cookie HttpOnly/Secure/__Host- → /me → logout invalida la sesión en el servidor", async () => {
    const r = await signup("yo@x.com");
    const setCookie = r.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/^__Host-gs_session=[A-Za-z0-9_-]{43};/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).not.toMatch(/Domain=/);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(JSON.stringify(await r.clone().json())).not.toContain(PASS);

    const cookie = cookieOf(r);
    expect(await (await call(me, "/api/auth/me", { method: "GET", cookie })).json()).toEqual({ user: { email: "yo@x.com", role: "user", displayName: null }, quota: { used: 0, limit: 200 } });
    const out = await call(logout, "/api/auth/logout", { cookie });
    expect(out.headers.get("set-cookie")).toContain("Max-Age=0");
    const after = await call(me, "/api/auth/me", { method: "GET", cookie });
    expect(after.status).toBe(200);
    expect(await after.json()).toEqual({ user: null }); // el token viejo ya no sirve
  });

  it("registro abierto a cualquier correo válido; rechaza contraseña inválida, correo inválido y JSON inválido", async () => {
    expect((await call(register, "/api/auth/register", { body: { email: "cualquiera@x.com", password: PASS } })).status).toBe(200);
    expect((await call(register, "/api/auth/register", { body: { email: "no-es-correo", password: PASS } })).status).toBe(400);
    expect((await call(register, "/api/auth/register", { body: { email: "yo@x.com", password: "abc" } })).status).toBe(400);
    expect((await call(register, "/api/auth/register", { headers: { "content-type": "text/plain" } })).status).toBe(415);
    const bad = await register(new Request(`${ORIGIN}/api/auth/register`, { method: "POST", headers: { host: HOST, origin: ORIGIN, "content-type": "application/json" }, body: "{no" }));
    expect(bad.status).toBe(400);
  });

  it("origen: POST desde otro sitio o sin Origin ni Sec-Fetch-Site se rechaza en producción", async () => {
    const body = { email: "yo@x.com", password: PASS };
    expect((await call(register, "/api/auth/register", { body, origin: "https://evil.example" })).status).toBe(403);
    expect((await call(register, "/api/auth/register", { body, origin: null })).status).toBe(403);
    expect((await call(register, "/api/auth/register", { body, origin: null, headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await call(register, "/api/auth/register", { body, origin: null, headers: { "sec-fetch-site": "same-origin" } })).status).toBe(200);
  });

  it("login con clave incorrecta y correo inexistente responden igual", async () => {
    await signup("yo@x.com");
    const a = await call(login, "/api/auth/login", { body: { email: "yo@x.com", password: "otra-clave-larga" } });
    const b = await call(login, "/api/auth/login", { body: { email: "nadie@x.com", password: "otra-clave-larga" } });
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(await a.json()).toEqual(await b.json());
    expect(a.headers.get("set-cookie")).toBeNull();
  });

  it("limitador: devuelve 429 con Retry-After", async () => {
    let last: Response | null = null;
    for (let i = 0; i < 7; i++) last = await call(login, "/api/auth/login", { body: { email: "yo@x.com", password: "mala-clave-larga" } });
    expect(last?.status).toBe(429);
    expect(Number(last?.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("sin AUTH_SECRET en producción las rutas fallan cerradas (503)", async () => {
    const saved = process.env.AUTH_SECRET;
    delete process.env.AUTH_SECRET;
    expect((await call(register, "/api/auth/register", { body: { email: "yo@x.com", password: PASS } })).status).toBe(503);
    expect((await call(me, "/api/auth/me", { method: "GET" })).status).toBe(503);
    process.env.AUTH_SECRET = saved;
  });
});

describe("POST /api/sync con sesión", () => {
  it("sin cookie, con cookie falsa o vencida: 401 y no escribe nada", async () => {
    const op = catOp("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "Comida");
    expect((await call(sync, "/api/sync", { body: { ops: [op] } })).status).toBe(401);
    expect((await call(sync, "/api/sync", { body: { ops: [op] }, cookie: `__Host-gs_session=${"a".repeat(43)}` })).status).toBe(401);
    // el viejo "Authorization: Bearer <SYNC_TOKEN>" ya no abre nada
    expect((await call(sync, "/api/sync", { body: { ops: [op] }, headers: { authorization: "Bearer lo-que-sea" } })).status).toBe(401);
    const { rows } = await ctx.client.query("select 1 from categories");
    expect(rows).toHaveLength(0);
  });

  it("el user_id sale de la sesión, nunca del cuerpo: dos cuentas quedan aisladas por HTTP", async () => {
    const a = cookieOf(await signup("yo@x.com"));
    const b = cookieOf(await signup("otra@x.com"));
    const id = "11111111-1111-4111-8111-111111111111";
    const own = await call(sync, "/api/sync", { cookie: a, body: { ops: [catOp(id, "22222222-2222-4222-8222-222222222222", "Comida")] } });
    expect(own.status).toBe(200);
    expect((await own.json()).results[0].status).toBe("applied");

    // B intenta con el mismo id y con campos extra (userId) en el cuerpo
    const evil = { ...catOp(id, "33333333-3333-4333-8333-333333333333", "Hack"), userId: "x", payload: { ...catOp(id, "x", "Hack").payload, userId: "x" } };
    const r = await call(sync, "/api/sync", { cookie: b, body: { ops: [evil] } });
    expect((await r.json()).results[0]).toMatchObject({ status: "error", error: "Identificador no disponible" });
    const { rows } = await ctx.client.query<{ name: string; email: string }>("select c.name, u.email from categories c join users u on u.id = c.user_id");
    expect(rows).toEqual([{ name: "Comida", email: "yo@x.com" }]);
  });

  it("sync de otro origen se rechaza (CSRF) y un cuerpo enorme da 413", async () => {
    const a = cookieOf(await signup("yo@x.com"));
    expect((await call(sync, "/api/sync", { cookie: a, origin: "https://evil.example", body: { ops: [] } })).status).toBe(403);
    const big = await call(sync, "/api/sync", { cookie: a, body: { ops: [{ x: "y".repeat(1_100_000) }] } });
    expect(big.status).toBe(413);
  });

  it("límite por usuario: 429 tras excederlo, sin afectar a otro usuario", async () => {
    const a = cookieOf(await signup("yo@x.com"));
    const b = cookieOf(await signup("otra@x.com"));
    await ctx.client.exec("insert into rate_limits(key,count) select key, 0 from rate_limits where false"); // tabla accesible
    // Se simula el contador al borde del límite usando la clave real del usuario A
    const { limiterKey } = await import("@/auth/ratelimit");
    const { rows } = await ctx.client.query<{ id: string }>("select id from users where email = 'yo@x.com'");
    await ctx.client.query("insert into rate_limits(key,window_start,count) values ($1, now(), 240)", [limiterKey("s".repeat(40), "sync", rows[0]!.id)]);
    const blocked = await call(sync, "/api/sync", { cookie: a, body: { ops: [catOp("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "X")] } });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    expect((await call(sync, "/api/sync", { cookie: b, body: { ops: [catOp("44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555", "Y")] } })).status).toBe(200);
  });
});

describe("cupo de gastos por usuario (POST /api/sync)", () => {
  const OWNER = "agustinbrites@gmail.com";
  const LATER = "2099-01-01T00:00:00.000Z"; // posterior a los gastos sembrados (LWW)
  let CAT = "";
  let n = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  const expenseOp = (id: string, o: { operation?: string; description?: string; deletedAt?: string | null; t?: string } = {}) => {
    const t = o.t ?? T;
    return {
      opId: uuid(), operation: o.operation ?? "create", entity: "expense", entityId: id, createdAt: t,
      payload: { id, description: o.description ?? "Cena", categoryId: CAT, subcategoryId: null, currency: "ARS", amount: 10, fxToBaseSnapshot: 1, baseAmountSnapshot: 10, spentAt: T, createdAt: T, updatedAt: t, deletedAt: o.deletedAt ?? null },
    };
  };
  const push = async (cookie: string, ops: unknown[]) => {
    const r = await call(sync, "/api/sync", { cookie, body: { ops } });
    expect(r.status).toBe(200);
    return (await r.json()) as { results: { status: string; error?: string; code?: string }[]; quota: { used: number; limit: number | null } };
  };
  /** Cuenta con categoría y `count` gastos activos cargados directo en la base (rápido). */
  let seed = 0;
  const account = async (email: string, count: number) => {
    seed++;
    const cookie = cookieOf(await signup(email));
    const { rows } = await ctx.client.query<{ id: string }>("select id from users where email = $1", [email]);
    const userId = rows[0]!.id;
    CAT = uuid(); // un id por cuenta: los ids son globales
    await ctx.client.exec(`insert into categories(id,user_id,name) values('${CAT}','${userId}','Comida') `);
    await ctx.client.exec(`insert into expenses(id,user_id,description,category_id,currency,amount,fx_to_base_snapshot,base_amount_snapshot,spent_at)
      select ('10000000-' || lpad(${seed}::text, 4, '0') || '-4000-8000-' || lpad(g::text, 12, '0'))::uuid, '${userId}', 'x', '${CAT}', 'ARS', 1, 1, 1, now() from generate_series(1, ${count}) g`);
    return { cookie, userId };
  };
  const firstId = (acct: number) => `10000000-${String(acct).padStart(4, "0")}-4000-8000-000000000001`;

  it("usuario normal: acepta hasta 200 y el 201 se rechaza con quota_exceeded (sin tocar lo existente)", async () => {
    const { cookie } = await account("yo@x.com", 199);
    const ok = await push(cookie, [expenseOp(uuid())]);
    expect(ok.results[0]?.status).toBe("applied");
    expect(ok.quota).toEqual({ used: 200, limit: 200 });

    const blocked = await push(cookie, [expenseOp(uuid())]);
    expect(blocked.results[0]).toMatchObject({ status: "error", code: "quota_exceeded", error: "Límite de 200 gastos alcanzado. Borrá alguno para poder cargar más." });
    expect(blocked.quota).toEqual({ used: 200, limit: 200 });
    expect((await ctx.client.query("select 1 from expenses")).rows).toHaveLength(200);
    // la operación rechazada no queda registrada como aplicada: puede reintentarse al liberar cupo
    expect((await ctx.client.query("select 1 from sync_queue")).rows).toHaveLength(1);
  });

  it("en un lote, solo entran los que caben; un lote concurrente tampoco pasa del tope", async () => {
    const { cookie } = await account("yo@x.com", 195);
    const batch = await push(cookie, Array.from({ length: 10 }, () => expenseOp(uuid())));
    expect(batch.results.filter((r) => r.status === "applied")).toHaveLength(5);
    expect(batch.results.filter((r) => r.code === "quota_exceeded")).toHaveLength(5);

    const { cookie: c2 } = await account("otra@x.com", 190);
    const parallel = await Promise.all([1, 2, 3, 4].map(() => push(c2, Array.from({ length: 10 }, () => expenseOp(uuid())))));
    expect(parallel.flatMap((p) => p.results).filter((r) => r.status === "applied")).toHaveLength(10);
    const { rows } = await ctx.client.query<{ n: number }>("select count(*)::int n from expenses e join users u on u.id = e.user_id where u.email = 'otra@x.com'");
    expect(rows[0]?.n).toBe(200);
  });

  it("borrar (soft-delete) libera cupo; borrar en el tope nunca se rechaza", async () => {
    const { cookie } = await account("yo@x.com", 200);
    const del = await push(cookie, [expenseOp(firstId(seed), { operation: "delete", deletedAt: LATER, t: LATER })]);
    expect(del.results[0]?.status).toBe("applied");
    expect(del.quota).toEqual({ used: 199, limit: 200 });

    expect((await push(cookie, [expenseOp(uuid())])).results[0]?.status).toBe("applied");
    expect((await push(cookie, [expenseOp(uuid())])).results[0]).toMatchObject({ status: "error", code: "quota_exceeded" });
  });

  it("editar un gasto existente con 200 activos está permitido", async () => {
    const { cookie } = await account("yo@x.com", 200);
    const edit = await push(cookie, [expenseOp(firstId(seed), { operation: "update", description: "Editado", t: LATER })]);
    expect(edit.results[0]?.status).toBe("applied");
    expect(edit.quota).toEqual({ used: 200, limit: 200 });
    const { rows } = await ctx.client.query<{ description: string }>("select description from expenses where id = $1", [firstId(seed)]);
    expect(rows[0]?.description).toBe("Editado");
  });

  it("reactivar un gasto borrado cuenta como alta: se rechaza en el tope", async () => {
    const { cookie } = await account("yo@x.com", 200);
    await ctx.client.exec(`update expenses set deleted_at = now(), updated_at = now() - interval '1 day' where id = '${firstId(seed)}'`);
    await push(cookie, [expenseOp(uuid())]); // ocupa el cupo liberado
    const revive = await push(cookie, [expenseOp(firstId(seed), { operation: "update", t: LATER })]);
    expect(revive.results[0]).toMatchObject({ status: "error", code: "quota_exceeded" });
  });

  it("el cupo es por usuario: el de otra cuenta no cuenta", async () => {
    await account("lleno@x.com", 200);
    const { cookie } = await account("libre@x.com", 0);
    expect((await push(cookie, [expenseOp(uuid())])).results[0]?.status).toBe("applied");
  });

  it("agustinbrites@gmail.com supera los 200 gastos y /me informa 'sin límite'", async () => {
    const { cookie } = await account(OWNER, 200);
    const more = await push(cookie, Array.from({ length: 5 }, () => expenseOp(uuid())));
    expect(more.results.map((r) => r.status)).toEqual(Array(5).fill("applied"));
    expect(more.quota).toEqual({ used: 205, limit: null });
    expect(await (await call(me, "/api/auth/me", { method: "GET", cookie })).json()).toEqual({ user: { email: OWNER, role: "user", displayName: null }, quota: { used: 205, limit: null } });
  });
});

describe("descarga de datos (GET /api/sync)", () => {
  const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const ops = (base: number, label: string) => [
    catOp(ID(base), ID(base + 1), `Cat ${label}`),
    {
      opId: ID(base + 2), operation: "create", entity: "expense", entityId: ID(base + 3), createdAt: T,
      payload: { id: ID(base + 3), description: `Gasto ${label}`, categoryId: ID(base), subcategoryId: null, currency: "ARS", amount: 10, fxToBaseSnapshot: 1, baseAmountSnapshot: 10, spentAt: T, createdAt: T, updatedAt: T, deletedAt: null },
    },
    { opId: ID(base + 4), operation: "create", entity: "budget", entityId: "global", createdAt: T, payload: { scope: "global", monthlyLimit: 1000, updatedAt: T, deletedAt: null } },
  ];
  const get = (cookie?: string, query = "") => call(pull, `/api/sync${query}`, { method: "GET", ...(cookie ? { cookie } : {}) });

  it("sin sesión responde 401 y no expone ningún dato", async () => {
    const a = cookieOf(await signup("a@x.com"));
    expect((await call(sync, "/api/sync", { cookie: a, body: { ops: ops(100, "A") } })).status).toBe(200);

    const anon = await get();
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: "unauthorized" });
    const bogus = await get("__Host-gs_session=" + "x".repeat(43));
    expect(bogus.status).toBe(401);
    expect(bogus.headers.get("cache-control")).toBe("no-store");
  });

  it("cada usuario descarga solo lo suyo (y nada del otro)", async () => {
    const a = cookieOf(await signup("a@x.com"));
    const b = cookieOf(await signup("b@x.com"));
    await call(sync, "/api/sync", { cookie: a, body: { ops: ops(100, "A") } });
    await call(sync, "/api/sync", { cookie: b, body: { ops: ops(200, "B") } });

    const gotA = await (await get(a)).json();
    expect(gotA.categories.map((c: { name: string }) => c.name)).toEqual(["Cat A"]);
    expect(gotA.expenses.map((e: { description: string }) => e.description)).toEqual(["Gasto A"]);
    expect(gotA.budgets).toHaveLength(1);
    expect(gotA.quota).toEqual({ used: 1, limit: 200 });
    const gotB = await (await get(b)).json();
    expect(gotB.expenses.map((e: { description: string }) => e.description)).toEqual(["Gasto B"]);
    expect(JSON.stringify(gotA)).not.toContain("Gasto B");
    expect(JSON.stringify(gotB)).not.toContain("Gasto A");
  });

  it("incluye tombstones, respeta ?since= y rechaza un since inválido", async () => {
    const a = cookieOf(await signup("a@x.com"));
    const old = ops(100, "A");
    const del = {
      opId: ID(300), operation: "delete", entity: "expense", entityId: ID(103), createdAt: "2026-03-01T00:00:00.000Z",
      payload: { ...(old[1] as { payload: object }).payload, updatedAt: "2026-03-01T00:00:00.000Z", deletedAt: "2026-03-01T00:00:00.000Z" },
    };
    await call(sync, "/api/sync", { cookie: a, body: { ops: [...old, del] } });

    const full = await (await get(a)).json();
    expect(full.expenses[0]).toMatchObject({ id: ID(103), deletedAt: "2026-03-01T00:00:00.000Z" });
    expect(full.hasMore).toBe(false);

    const recent = await (await get(a, "?since=2026-02-01T00:00:00.000Z")).json();
    expect(recent.expenses).toHaveLength(1);
    expect(recent.categories).toHaveLength(0);
    expect((await get(a, "?since=ayer")).status).toBe(400);
  });
});
