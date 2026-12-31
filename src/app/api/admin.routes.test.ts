import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "@/auth/password";
import { createTestDb } from "@/sync/test-helpers";
import { ensureAdmin } from "../../../scripts/seed-admin.mjs";

const ctx = await createTestDb();
vi.mock("@/db", () => ({ createSyncDb: () => ({ db: ctx.db, close: async () => undefined }), getDb: () => ctx.db }));

const { POST: register } = await import("./auth/register/route");
const { POST: login } = await import("./auth/login/route");
const { GET: me } = await import("./auth/me/route");
const { POST: sync } = await import("./sync/route");
const adminUsers = await import("./admin/users/route");
const adminUser = await import("./admin/users/[id]/route");
const shared = await import("./shared/route");

const HOST = "gastos.example.com";
const ORIGIN = `https://${HOST}`;
const env = { ...process.env };
beforeAll(() => void Object.assign(process.env, { DATABASE_URL: "postgres://fake", AUTH_SECRET: "s".repeat(40), NODE_ENV: "production" }));
afterAll(() => void Object.assign(process.env, env));

const query = async (text: string, params?: unknown[]) => ({ rows: (await ctx.client.query(text, params)).rows as Record<string, unknown>[] });
beforeEach(async () => {
  await ctx.reset();
  await ctx.client.exec("truncate shared_expenses cascade; delete from users where id <> '00000000-0000-0000-0000-000000000000'");
});

const call = (handler: (r: Request) => Promise<Response>, path: string, init: { method?: string; cookie?: string; json?: unknown } = {}) =>
  handler(new Request(`${ORIGIN}${path}`, {
    method: init.method ?? "GET",
    headers: { host: HOST, origin: ORIGIN, ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.json !== undefined ? { "content-type": "application/json" } : {}) },
    body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
  }));
const withId = <T extends (r: Request, c: { params: Promise<{ id: string }> }) => Promise<Response>>(h: T, id: string) => (r: Request) => h(r, { params: Promise.resolve({ id }) });
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
const PASS = "una-clave-larga-123";
const signup = async (email: string) => {
  const r = await call(register, "/api/auth/register", { method: "POST", json: { email, password: PASS } });
  expect(r.status).toBe(200);
  const id = ((await query("select id from users where email=$1", [email])).rows[0] as { id: string }).id;
  return { cookie: cookieOf(r), id, email };
};
const adminLogin = async (password = "1234") => call(login, "/api/auth/login", { method: "POST", json: { email: "admin", password } });
const seedAdmin = async () => {
  await ensureAdmin(query);
  const r = await adminLogin();
  expect(r.status).toBe(200);
  return cookieOf(r);
};
const meOf = async (cookie: string) => (await (await call(me, "/api/auth/me", { cookie })).json()) as { user: { email: string; role: string } | null };

describe("cuenta admin sembrada", () => {
  it("se crea una sola vez, con hash scrypt (nunca texto plano) y rol admin", async () => {
    expect(await ensureAdmin(query)).toBe("created");
    expect(await ensureAdmin(query)).toBe("unchanged");
    expect(await ensureAdmin(query)).toBe("unchanged");
    const { rows } = await query("select email, role, password_hash from users where email = 'admin'");
    expect(rows).toHaveLength(1);
    const row = rows[0] as { role: string; password_hash: string };
    expect(row.role).toBe("admin");
    expect(row.password_hash).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(row.password_hash).not.toContain("1234");
    expect(await verifyPassword("1234", row.password_hash)).toBe(true); // el hash del script es compatible con el del servidor
  });

  it("volver a sembrar NO pisa una contraseña ya cambiada; si la cuenta existía sin rol, se lo asegura", async () => {
    await ensureAdmin(query, "inicial");
    const before = ((await query("select password_hash from users where email='admin'")).rows[0] as { password_hash: string }).password_hash;
    await ensureAdmin(query, "otra-distinta");
    expect(((await query("select password_hash from users where email='admin'")).rows[0] as { password_hash: string }).password_hash).toBe(before);

    await query("update users set role='user' where email='admin'");
    expect(await ensureAdmin(query)).toBe("promoted");
    expect(((await query("select role from users where email='admin'")).rows[0] as { role: string }).role).toBe("admin");
  });

  it("login con 'admin' y '1234' (también 'Admin ' normalizado); contraseña incorrecta, 401; /me informa el rol", async () => {
    await ensureAdmin(query);
    const ok = await adminLogin();
    expect(ok.status).toBe(200);
    const setCookie = ok.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/^__Host-gs_session=[A-Za-z0-9_-]{43};/);
    expect(await ok.clone().json()).toMatchObject({ user: { email: "admin", role: "admin" } });
    expect((await meOf(cookieOf(ok))).user).toMatchObject({ email: "admin", role: "admin" });
    expect((await call(login, "/api/auth/login", { method: "POST", json: { email: "  Admin ", password: "1234" } })).status).toBe(200);
    expect((await adminLogin("mala")).status).toBe(401);
  });

  it("'admin' no es un correo: nadie puede registrarlo; el login sigue limitando intentos", async () => {
    expect((await call(register, "/api/auth/register", { method: "POST", json: { email: "admin", password: PASS } })).status).toBe(400);
    expect((await call(login, "/api/auth/login", { method: "POST", json: { email: "no-es-correo", password: "x" } })).status).toBe(400);
    await ensureAdmin(query);
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await adminLogin("incorrecta")).status);
    expect(statuses.slice(0, 6)).toEqual(Array(6).fill(401));
    expect(statuses.at(-1)).toBe(429);
  });

  it("los usuarios normales tienen rol 'user' en el login y en /me", async () => {
    const u = await signup("normal@x.com");
    expect((await meOf(u.cookie)).user).toMatchObject({ email: "normal@x.com", role: "user" });
  });
});

describe("autorización de /api/admin", () => {
  it("sin sesión: 401 en todo", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    for (const r of [
      await call(adminUsers.GET, "/api/admin/users"),
      await call(withId(adminUser.PATCH, id), `/api/admin/users/${id}`, { method: "PATCH", json: { displayName: "x" } }),
      await call(withId(adminUser.DELETE, id), `/api/admin/users/${id}`, { method: "DELETE", json: { confirmEmail: "x" } }),
    ]) {
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({ error: "unauthorized" });
    }
  });

  it("usuario normal: 403 en todo y no se modifica nada", async () => {
    const victim = await signup("victima@x.com");
    const normal = await signup("normal@x.com");
    const list = await call(adminUsers.GET, "/api/admin/users", { cookie: normal.cookie });
    expect(list.status).toBe(403);
    expect(await list.json()).toEqual({ error: "forbidden" });
    const patch = await call(withId(adminUser.PATCH, victim.id), `/api/admin/users/${victim.id}`, { method: "PATCH", cookie: normal.cookie, json: { displayName: "hack", password: "nueva-clave-1" } });
    expect(patch.status).toBe(403);
    const del = await call(withId(adminUser.DELETE, victim.id), `/api/admin/users/${victim.id}`, { method: "DELETE", cookie: normal.cookie, json: { confirmEmail: "victima@x.com" } });
    expect(del.status).toBe(403);
    const row = (await query("select display_name, password_hash from users where id=$1", [victim.id])).rows[0] as { display_name: string | null; password_hash: string };
    expect(row.display_name).toBeNull();
    expect(await verifyPassword(PASS, row.password_hash)).toBe(true);
    expect((await meOf(victim.cookie)).user).not.toBeNull();
  });

  it("el rol se lee de la base en cada pedido: si pierde el rol, pierde el acceso al instante", async () => {
    const cookie = await seedAdmin();
    expect((await call(adminUsers.GET, "/api/admin/users", { cookie })).status).toBe(200);
    await query("update users set role='user' where email='admin'");
    expect((await call(adminUsers.GET, "/api/admin/users", { cookie })).status).toBe(403);
  });

  it("rechaza escrituras desde otro origen", async () => {
    const cookie = await seedAdmin();
    const u = await signup("x@x.com");
    const r = await withId(adminUser.PATCH, u.id)(new Request(`${ORIGIN}/api/admin/users/${u.id}`, { method: "PATCH", headers: { host: HOST, origin: "https://evil.example", cookie, "content-type": "application/json" }, body: JSON.stringify({ displayName: "x" }) }));
    expect(r.status).toBe(403);
  });
});

describe("gestión de cuentas (admin)", () => {
  it("lista cuentas con rol, gastos activos y alta; sin el usuario técnico y sin hashes", async () => {
    const cookie = await seedAdmin();
    const ana = await signup("ana@x.com");
    await signup("beto@x.com");
    const T = "2026-01-01T00:00:00.000Z";
    const cat = "00000000-0000-4000-8000-000000000001";
    const exp = (n: number, deletedAt: string | null) => ({ opId: `00000000-0000-4000-8000-0000000001${n}0`, operation: "create", entity: "expense", entityId: `00000000-0000-4000-8000-0000000002${n}0`, createdAt: T, payload: { id: `00000000-0000-4000-8000-0000000002${n}0`, description: "g", categoryId: cat, subcategoryId: null, currency: "ARS", amount: 10, fxToBaseSnapshot: 1, baseAmountSnapshot: 10, spentAt: T, createdAt: T, updatedAt: T, deletedAt } });
    const pushed = await call(sync, "/api/sync", { method: "POST", cookie: ana.cookie, json: { ops: [{ opId: "00000000-0000-4000-8000-000000000009", operation: "create", entity: "category", entityId: cat, createdAt: T, payload: { id: cat, name: "Comida", createdAt: T, updatedAt: T, deletedAt: null } }, exp(1, null), exp(2, null), exp(3, T)] } });
    expect(pushed.status).toBe(200);

    const r = await call(adminUsers.GET, "/api/admin/users", { cookie });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).not.toMatch(/password|scrypt/);
    const { users } = JSON.parse(text) as { users: { email: string; role: string; activeExpenses: number; displayName: string | null; createdAt: string }[] };
    expect(users.map((u) => u.email).sort()).toEqual(["admin", "ana@x.com", "beto@x.com"]);
    expect(users.find((u) => u.email === "ana@x.com")).toMatchObject({ role: "user", activeExpenses: 2 });
    expect(users.find((u) => u.email === "beto@x.com")?.activeExpenses).toBe(0);
    expect(users.find((u) => u.email === "admin")).toMatchObject({ role: "admin", displayName: "Administrador" });
    expect(Number.isNaN(Date.parse(users[0]!.createdAt))).toBe(false);
  });

  it("edita y borra el nombre visible; valida el largo", async () => {
    const cookie = await seedAdmin();
    const u = await signup("ana@x.com");
    const patch = (json: unknown) => call(withId(adminUser.PATCH, u.id), `/api/admin/users/${u.id}`, { method: "PATCH", cookie, json });
    expect((await patch({ displayName: "  Ana Pérez " })).status).toBe(200);
    expect(((await query("select display_name from users where id=$1", [u.id])).rows[0] as { display_name: string }).display_name).toBe("Ana Pérez");
    expect((await patch({ displayName: "" })).status).toBe(200);
    expect(((await query("select display_name from users where id=$1", [u.id])).rows[0] as { display_name: string | null }).display_name).toBeNull();
    expect((await patch({ displayName: "x".repeat(81) })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    const ghost = "22222222-2222-4222-8222-222222222222";
    expect((await call(withId(adminUser.PATCH, ghost), `/api/admin/users/${ghost}`, { method: "PATCH", cookie, json: { displayName: "x" } })).status).toBe(404);
    expect((await call(withId(adminUser.PATCH, "no-uuid"), "/api/admin/users/no-uuid", { method: "PATCH", cookie, json: { displayName: "x" } })).status).toBe(404);
  });

  it("resetea la contraseña con scrypt y cierra las sesiones de esa cuenta", async () => {
    const cookie = await seedAdmin();
    const u = await signup("ana@x.com");
    const second = cookieOf(await call(login, "/api/auth/login", { method: "POST", json: { email: "ana@x.com", password: PASS } }));
    expect((await meOf(u.cookie)).user).not.toBeNull();

    const r = await call(withId(adminUser.PATCH, u.id), `/api/admin/users/${u.id}`, { method: "PATCH", cookie, json: { password: "clave-nueva-456" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ sessionsRevoked: 2 });
    const hash = ((await query("select password_hash from users where id=$1", [u.id])).rows[0] as { password_hash: string }).password_hash;
    expect(hash).toMatch(/^scrypt\$/);
    expect(hash).not.toContain("clave-nueva-456");
    expect((await meOf(u.cookie)).user).toBeNull();
    expect((await meOf(second)).user).toBeNull();
    expect((await call(login, "/api/auth/login", { method: "POST", json: { email: "ana@x.com", password: PASS } })).status).toBe(401);
    expect((await call(login, "/api/auth/login", { method: "POST", json: { email: "ana@x.com", password: "clave-nueva-456" } })).status).toBe(200);

    const weak = await call(withId(adminUser.PATCH, u.id), `/api/admin/users/${u.id}`, { method: "PATCH", cookie, json: { password: "123" } });
    expect(weak.status).toBe(400);
    expect(await weak.json()).toMatchObject({ error: "weak_password", problem: "too_short" });
  });

  it("el admin puede cambiar su propia contraseña sin perder su sesión", async () => {
    const cookie = await seedAdmin();
    const id = ((await query("select id from users where email='admin'")).rows[0] as { id: string }).id;
    const r = await call(withId(adminUser.PATCH, id), `/api/admin/users/${id}`, { method: "PATCH", cookie, json: { password: "admin-nueva-clave" } });
    expect(r.status).toBe(200);
    expect((await meOf(cookie)).user).toMatchObject({ role: "admin" });
    expect((await adminLogin("1234")).status).toBe(401);
    expect((await adminLogin("admin-nueva-clave")).status).toBe(200);
  });

  it("borrar: exige confirmar el correo exacto y no deja borrarse a sí mismo ni al usuario técnico", async () => {
    const cookie = await seedAdmin();
    const adminId = ((await query("select id from users where email='admin'")).rows[0] as { id: string }).id;
    const u = await signup("ana@x.com");
    const del = (id: string, json: unknown) => call(withId(adminUser.DELETE, id), `/api/admin/users/${id}`, { method: "DELETE", cookie, json });

    expect((await del(u.id, {})).status).toBe(400);
    expect(await (await del(u.id, { confirmEmail: "otra@x.com" })).json()).toEqual({ error: "confirmation_mismatch" });
    expect((await query("select 1 from users where id=$1", [u.id])).rows).toHaveLength(1);

    const self = await del(adminId, { confirmEmail: "admin" });
    expect(self.status).toBe(409);
    expect(await self.json()).toEqual({ error: "cannot_delete_self" });
    expect((await del("00000000-0000-0000-0000-000000000000", { confirmEmail: "x" })).status).toBe(404);
    expect((await meOf(cookie)).user).toMatchObject({ email: "admin" });
  });

  it("borrar en cascada: datos, sesiones y gastos compartidos propios; lo ajeno queda intacto", async () => {
    const cookie = await seedAdmin();
    const ana = await signup("ana@x.com");
    const beto = await signup("beto@x.com");
    const caro = await signup("caro@x.com");
    const T = "2026-01-01T00:00:00.000Z";
    const cat = "00000000-0000-4000-8000-0000000000a1";
    const ops = [
      { opId: "00000000-0000-4000-8000-0000000000b1", operation: "create", entity: "category", entityId: cat, createdAt: T, payload: { id: cat, name: "Comida", createdAt: T, updatedAt: T, deletedAt: null } },
      { opId: "00000000-0000-4000-8000-0000000000b2", operation: "create", entity: "expense", entityId: "00000000-0000-4000-8000-0000000000c1", createdAt: T, payload: { id: "00000000-0000-4000-8000-0000000000c1", description: "g", categoryId: cat, subcategoryId: null, currency: "ARS", amount: 10, fxToBaseSnapshot: 1, baseAmountSnapshot: 10, spentAt: T, createdAt: T, updatedAt: T, deletedAt: null } },
    ];
    expect((await call(sync, "/api/sync", { method: "POST", cookie: ana.cookie, json: { ops } })).status).toBe(200);
    const mk = async (creator: { cookie: string }, description: string, ids: string[]) => {
      const r = await call(shared.POST, "/api/shared", { method: "POST", cookie: creator.cookie, json: { description, totalAmount: 100, currency: "ARS", paymentInfo: "alias", mode: "equal", includeSelf: true, participants: ids.map((userId) => ({ userId })) } });
      expect(r.status).toBe(201);
    };
    await mk(ana, "De Ana", [beto.id]); // la creó la víctima
    await mk(beto, "Solo con Ana", [ana.id]); // ajeno, único deudor = víctima → queda huérfano
    await mk(beto, "Con Ana y Caro", [ana.id, caro.id]); // ajeno, queda la parte de Caro

    const r = await call(withId(adminUser.DELETE, ana.id), `/api/admin/users/${ana.id}`, { method: "DELETE", cookie, json: { confirmEmail: "ANA@x.com" } });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ id: ana.id, expensesDeleted: 1, sharedExpensesDeleted: 2, sharesRemoved: 2 });

    const count = async (table: string, where = "true") => Number(((await query(`select count(*)::int as n from ${table} where ${where}`)).rows[0] as { n: number }).n);
    expect(await count("users", `id='${ana.id}'`)).toBe(0);
    for (const t of ["expenses", "categories", "sessions"]) expect(await count(t, `user_id='${ana.id}'`)).toBe(0);
    expect((await meOf(ana.cookie)).user).toBeNull();
    expect((await query("select description from shared_expenses order by description")).rows).toEqual([{ description: "Con Ana y Caro" }]);
    expect((await query("select u.email from shared_shares s join users u on u.id=s.debtor_id")).rows).toEqual([{ email: "caro@x.com" }]);
    // los demás siguen con su cuenta y sesión
    expect((await meOf(beto.cookie)).user).not.toBeNull();
    expect((await meOf(caro.cookie)).user).not.toBeNull();
    expect((await meOf(cookie)).user).toMatchObject({ role: "admin" });
    // y la lista ya no la muestra
    const { users } = (await (await call(adminUsers.GET, "/api/admin/users", { cookie })).json()) as { users: { email: string }[] };
    expect(users.map((x) => x.email)).not.toContain("ana@x.com");
  });

  it("no afecta las reglas de cupo: la cuenta del dueño sigue sin límite y las demás con tope de 200", async () => {
    const owner = await signup("agustinbrites@gmail.com");
    const other = await signup("otra@x.com");
    expect(((await (await call(me, "/api/auth/me", { cookie: owner.cookie })).json()) as { quota: { limit: number | null } }).quota.limit).toBeNull();
    expect(((await (await call(me, "/api/auth/me", { cookie: other.cookie })).json()) as { quota: { limit: number | null } }).quota.limit).toBe(200);
  });
});
