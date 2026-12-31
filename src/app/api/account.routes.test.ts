import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyPassword } from "@/auth/password";
import { createTestDb } from "@/sync/test-helpers";
import { ensureAdmin } from "../../../scripts/seed-admin.mjs";

const ctx = await createTestDb();
vi.mock("@/db", () => ({ createSyncDb: () => ({ db: ctx.db, close: async () => undefined }), getDb: () => ctx.db }));

const { POST: register } = await import("./auth/register/route");
const { POST: login } = await import("./auth/login/route");
const { GET: me } = await import("./auth/me/route");
const account = await import("./account/route");
const emailRoute = await import("./account/email/route");
const passwordRoute = await import("./account/password/route");
const shared = await import("./shared/route");
const search = await import("./users/search/route");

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
const cookieOf = (r: Response) => (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
const PASS = "una-clave-larga-123";
const signup = async (email: string) => {
  const r = await call(register, "/api/auth/register", { method: "POST", json: { email, password: PASS } });
  expect(r.status).toBe(200);
  return { cookie: cookieOf(r), id: ((await query("select id from users where email=$1", [email])).rows[0] as { id: string }).id };
};
const signin = async (email: string, password: string) => call(login, "/api/auth/login", { method: "POST", json: { email, password } });
const alive = async (cookie: string) => ((await (await call(me, "/api/auth/me", { cookie })).json()) as { user: unknown }).user !== null;
const changeEmail = (cookie: string, email: string, currentPassword = PASS) => call(emailRoute.POST, "/api/account/email", { method: "POST", cookie, json: { email, currentPassword } });
const names = (cookie: string, json: unknown) => call(account.PATCH, "/api/account", { method: "PATCH", cookie, json });

describe("perfil: autorización", () => {
  it("sin sesión, 401 en todo", async () => {
    for (const r of [await call(account.GET, "/api/account"), await names("", { firstName: "x" }), await changeEmail("", "a@b.com"), await call(passwordRoute.POST, "/api/account/password", { method: "POST", json: { currentPassword: "a", newPassword: "bbbb" } })]) {
      expect(r.status).toBe(401);
    }
  });
  it("rechaza escrituras desde otro origen", async () => {
    const u = await signup("ana@x.com");
    const r = await emailRoute.POST(new Request(`${ORIGIN}/api/account/email`, { method: "POST", headers: { host: HOST, origin: "https://evil.example", cookie: u.cookie, "content-type": "application/json" }, body: JSON.stringify({ email: "z@x.com", currentPassword: PASS }) }));
    expect(r.status).toBe(403);
  });
});

describe("nombre y apellido", () => {
  it("cuentas nuevas con '-'; se guardan, se limpian a '-' y se validan", async () => {
    const u = await signup("ana@x.com");
    expect(await (await call(account.GET, "/api/account", { cookie: u.cookie })).json()).toEqual({ email: "ana@x.com", firstName: "-", lastName: "-", emailLocked: false });
    expect(await (await names(u.cookie, { firstName: "  María  José ", lastName: "O'Brien-Pérez" })).json()).toMatchObject({ firstName: "María José", lastName: "O'Brien-Pérez" });
    expect(await (await names(u.cookie, { lastName: "" })).json()).toMatchObject({ firstName: "María José", lastName: "-" });
    for (const bad of [{ firstName: "x".repeat(41) }, { firstName: "<b>x</b>" }, { firstName: "123" }, {}]) expect((await names(u.cookie, bad)).status).toBe(400);
  });

  it("buscar amigos por nombre, apellido, 'nombre apellido' o correo; muestra nombre y correo; '-' no cuenta", async () => {
    const ana = await signup("ana@x.com");
    const beto = await signup("beto@x.com");
    await signup("sinnombre@x.com");
    await names(beto.cookie, { firstName: "Roberto", lastName: "Gómez" });
    const find = async (q: string) => ((await (await call(search.GET, `/api/users/search?q=${encodeURIComponent(q)}`, { cookie: ana.cookie })).json()) as { users: { email: string; firstName: string; lastName: string }[] }).users;
    for (const q of ["robert", "GÓMEZ", "roberto gómez", "beto@x", "o gó"]) expect((await find(q)).map((u) => u.email), q).toEqual(["beto@x.com"]);
    expect(await find("beto")).toEqual([expect.objectContaining({ email: "beto@x.com", firstName: "Roberto", lastName: "Gómez" })]);
    expect((await find("sinnombre")).map((u) => u.email)).toEqual(["sinnombre@x.com"]);
    expect(await find("---")).toEqual([]); // el '-' de relleno no se busca
    expect((await find("ana")).map((u) => u.email)).not.toContain("ana@x.com"); // nunca a uno mismo
  });
});

describe("cambiar correo", () => {
  it("exige la contraseña actual, mantiene la sesión, y el correo viejo deja de servir para entrar", async () => {
    const u = await signup("ana@x.com");
    expect((await changeEmail(u.cookie, "nuevo@x.com", "incorrecta")).status).toBe(403);
    expect(((await query("select email from users where id=$1", [u.id])).rows[0] as { email: string }).email).toBe("ana@x.com");

    const r = await changeEmail(u.cookie, "  NUEVO@x.com ");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ email: "nuevo@x.com", changed: true });
    expect(await alive(u.cookie)).toBe(true);
    expect((await signin("ana@x.com", PASS)).status).toBe(401);
    expect((await signin("nuevo@x.com", PASS)).status).toBe(200);
    expect(((await (await call(me, "/api/auth/me", { cookie: u.cookie })).json()) as { user: { email: string } }).user.email).toBe("nuevo@x.com");
  });

  it("no se puede tomar el correo de otra cuenta; el mismo correo es un no-op; se puede volver al anterior", async () => {
    const ana = await signup("ana@x.com");
    await signup("beto@x.com");
    expect(await (await changeEmail(ana.cookie, "beto@x.com")).json()).toEqual({ error: "email_taken" });
    expect(await (await changeEmail(ana.cookie, "ana@x.com")).json()).toEqual({ email: "ana@x.com", changed: false });
    expect((await changeEmail(ana.cookie, "otro@x.com")).status).toBe(200);
    expect((await changeEmail(ana.cookie, "ana@x.com")).status).toBe(200); // vuelve al correo original
    expect((await signin("ana@x.com", PASS)).status).toBe(200);
    expect((await changeEmail(ana.cookie, "no-es-correo")).status).toBe(400);
    expect((await changeEmail(ana.cookie, "admin")).status).toBe(400);
  });

  it("los amigos y gastos compartidos ven el correo nuevo automáticamente (van por id)", async () => {
    const ana = await signup("ana@x.com");
    const beto = await signup("beto@x.com");
    const created = await call(shared.POST, "/api/shared", { method: "POST", cookie: ana.cookie, json: { description: "Cena", totalAmount: 100, currency: "ARS", paymentInfo: "alias", mode: "equal", includeSelf: true, participants: [{ userId: beto.id }] } });
    expect(created.status).toBe(201);
    expect((await changeEmail(beto.cookie, "roberto@x.com")).status).toBe(200);
    const list = (await (await call(shared.GET, "/api/shared", { cookie: ana.cookie })).json()) as { created: { shares: { debtorEmail: string }[] }[] };
    expect(list.created[0]!.shares.map((s) => s.debtorEmail)).toEqual(["roberto@x.com"]);
    const mine = (await (await call(shared.GET, "/api/shared", { cookie: beto.cookie })).json()) as { owed: { creatorEmail: string }[] };
    expect(mine.owed).toHaveLength(1);
    // y buscarlo por el correo nuevo
    expect(((await (await call(search.GET, "/api/users/search?q=roberto", { cookie: ana.cookie })).json()) as { users: { email: string }[] }).users.map((u) => u.email)).toEqual(["roberto@x.com"]);
  });

  it("el correo del dueño no se puede asignar a otra cuenta ni quitar de la suya; la cuenta admin tampoco cambia el suyo", async () => {
    const other = await signup("otra@x.com");
    expect(await (await changeEmail(other.cookie, "agustinbrites@gmail.com")).json()).toEqual({ error: "email_reserved" });
    const owner = await signup("agustinbrites@gmail.com");
    expect(await (await changeEmail(owner.cookie, "otro@x.com")).json()).toEqual({ error: "email_locked" });
    expect((await call(account.GET, "/api/account", { cookie: owner.cookie }).then((r) => r.json())).emailLocked).toBe(true);

    await ensureAdmin(query);
    const admin = cookieOf(await signin("admin", "1234"));
    expect(await (await changeEmail(admin, "admin@x.com", "1234")).json()).toEqual({ error: "email_locked" });
  });

  it("limita los intentos de contraseña", async () => {
    const u = await signup("ana@x.com");
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await changeEmail(u.cookie, "nuevo@x.com", "mala")).status);
    expect(statuses.slice(0, 8)).toEqual(Array(8).fill(403));
    expect(statuses.at(-1)).toBe(429);
  });
});

describe("cambiar contraseña", () => {
  it("exige la actual, aplica la política, re-hashea con scrypt y cierra las otras sesiones", async () => {
    const u = await signup("ana@x.com");
    const other = cookieOf(await signin("ana@x.com", PASS));
    const pw = (currentPassword: string, newPassword: string) => call(passwordRoute.POST, "/api/account/password", { method: "POST", cookie: u.cookie, json: { currentPassword, newPassword } });

    expect((await pw("incorrecta", "clave-nueva-456")).status).toBe(403);
    const weak = await pw(PASS, "123");
    expect(weak.status).toBe(400);
    expect(await weak.json()).toMatchObject({ error: "weak_password", problem: "too_short" });

    const ok = await pw(PASS, "clave-nueva-456");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ sessionsRevoked: 1 });
    expect(await alive(u.cookie)).toBe(true);
    expect(await alive(other)).toBe(false);
    const hash = ((await query("select password_hash from users where id=$1", [u.id])).rows[0] as { password_hash: string }).password_hash;
    expect(hash).toMatch(/^scrypt\$/);
    expect(await verifyPassword("clave-nueva-456", hash)).toBe(true);
    expect((await signin("ana@x.com", PASS)).status).toBe(401);
  });
});
