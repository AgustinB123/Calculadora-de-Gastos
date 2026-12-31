import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { LEGACY_USER_ID } from "@/db/schema";
import { clientIp, isSameOrigin, readJson } from "@/security/request";
import { processSyncBody } from "@/sync/server";
import { createTestDb } from "@/sync/test-helpers";
import { loadAuthConfig, type AuthConfig } from "./config";
import { checkPasswordPolicy, hashPassword, isWeakPassword, verifyPassword } from "./password";
import { limiterKey, rateLimit } from "./ratelimit";
import { login, register } from "./service";
import { clearedSessionCookie, createSession, destroySession, findSession, hashToken, readCookie, sessionCookie } from "./session";

const ctx = await createTestDb();
const { db } = ctx;
beforeEach(() => ctx.reset());

const SECRET = "x".repeat(40);
const config = (over: Partial<AuthConfig> = {}): AuthConfig => ({ secret: SECRET, production: false, cookieName: "gs_session", ...over });
const PASS = "una-clave-larga-123";

describe("configuración", () => {
  it("en producción exige AUTH_SECRET de 32+ caracteres (falla cerrado)", () => {
    expect(loadAuthConfig({ NODE_ENV: "production" })).toMatchObject({ ok: false });
    expect(loadAuthConfig({ NODE_ENV: "production", AUTH_SECRET: "corto" })).toMatchObject({ ok: false });
    const ok = loadAuthConfig({ NODE_ENV: "production", AUTH_SECRET: SECRET });
    expect(ok).toMatchObject({ ok: true, config: { production: true, cookieName: "__Host-gs_session" } });
  });
  it("registro abierto: ALLOWED_EMAILS ya no se usa ni en producción", async () => {
    expect(loadAuthConfig({ NODE_ENV: "production", AUTH_SECRET: SECRET, ALLOWED_EMAILS: "solo@x.com" })).toMatchObject({ ok: true });
    expect(await register(db, config({ production: true }), { email: "cualquiera@x.com", password: PASS }, "8.8.8.8")).toMatchObject({ ok: true });
  });
});

describe("contraseñas", () => {
  it("hash con scrypt, verificación correcta/incorrecta, sal distinta por hash", async () => {
    const h1 = await hashPassword(PASS), h2 = await hashPassword(PASS);
    expect(h1).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(h1).not.toBe(h2);
    expect(h1).not.toContain(PASS);
    expect(await verifyPassword(PASS, h1)).toBe(true);
    expect(await verifyPassword(PASS + "x", h1)).toBe(false);
  });
  it("hashes inválidos o manipulados nunca autentican (legacy '!', parámetros absurdos, vacío)", async () => {
    for (const bad of ["!", "", "scrypt$1$1$1$a$b", "scrypt$99999999$8$1$AAAA$AAAA", "md5$a$b$c$d$e", "scrypt$32768$8$1$AAAA$"]) {
      expect(await verifyPassword("lo-que-sea", bad), bad).toBe(false);
    }
  });
  it("política: permite claves cortas (>= 4), rechaza vacías/largas/igual al correo y advierte las débiles", () => {
    expect(checkPasswordPolicy("123", "a@x.com")).toBe("too_short");
    expect(checkPasswordPolicy("1234", "a@x.com")).toBeNull();
    expect(checkPasswordPolicy("x".repeat(200), "a@x.com")).toBe("too_long");
    expect(checkPasswordPolicy("A@X.COM", "a@x.com")).toBe("same_as_email");
    expect(checkPasswordPolicy("buena-clave-larga", "a@x.com")).toBeNull();
    expect(isWeakPassword("1234")).toBe(true);
    expect(isWeakPassword("aaaaaaaaaaaa")).toBe(true);
    expect(isWeakPassword("buena-clave-larga")).toBe(false);
  });
});

describe("registro e inicio de sesión", () => {
  it("registro correcto crea usuario (correo en minúsculas), sesión y no guarda la contraseña en claro", async () => {
    const r = await register(db, config(), { email: "  Yo@Example.COM ", password: PASS }, "1.1.1.1");
    expect(r).toMatchObject({ ok: true, user: { email: "yo@example.com" } });
    const [u] = await db.select().from(schema.users).where(eq(schema.users.email, "yo@example.com"));
    expect(u?.passwordHash).toMatch(/^scrypt\$/);
    expect(u?.passwordHash).not.toContain(PASS);
  });

  it("rechaza correo repetido, clave débil, entrada inválida y registro cerrado", async () => {
    await register(db, config(), { email: "yo@x.com", password: PASS }, "1.1.1.1");
    expect(await register(db, config(), { email: "YO@x.com", password: PASS }, "1.1.1.2")).toMatchObject({ ok: false, error: "email_taken", status: 409 });
    expect(await register(db, config(), { email: "n@x.com", password: "abc" }, "1.1.1.3")).toMatchObject({ ok: false, error: "weak_password" });
    expect(await register(db, config(), { email: "corta@x.com", password: "1234" }, "1.1.1.7")).toMatchObject({ ok: true });
    expect(await register(db, config(), { email: "no-es-correo", password: PASS }, "1.1.1.4")).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await register(db, config(), { email: "n@x.com" }, "1.1.1.5")).toMatchObject({ ok: false, error: "invalid_input" });
  });

  it("login: éxito, contraseña incorrecta y correo inexistente dan la misma respuesta", async () => {
    await register(db, config(), { email: "yo@x.com", password: PASS }, "9.9.9.9");
    expect(await login(db, config(), { email: "YO@x.com", password: PASS }, "2.2.2.2")).toMatchObject({ ok: true, user: { email: "yo@x.com" } });
    const wrong = await login(db, config(), { email: "yo@x.com", password: "otra-clave-larga" }, "2.2.2.2");
    const missing = await login(db, config(), { email: "nadie@x.com", password: PASS }, "2.2.2.2");
    expect(wrong).toEqual({ ok: false, status: 401, error: "invalid_credentials" });
    expect(missing).toEqual(wrong);
  });

  it("el usuario legacy no puede iniciar sesión nunca", async () => {
    expect(await login(db, config(), { email: "legacy@invalid.local", password: "!" }, "3.3.3.3")).toMatchObject({ ok: false, error: "invalid_credentials" });
    expect(await login(db, config(), { email: "legacy@invalid.local", password: "cualquier-clave-larga" }, "3.3.3.3")).toMatchObject({ ok: false });
  });

  it("el limitador bloquea la fuerza bruta por correo y por IP, y no mezcla cuentas", async () => {
    await register(db, config(), { email: "yo@x.com", password: PASS }, "9.9.9.9");
    const results: string[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await login(db, config(), { email: "yo@x.com", password: "mala-clave-larga" + i }, `10.0.0.${i}`); // IPs distintas: frena el límite por correo
      results.push(r.ok ? "ok" : r.error);
    }
    expect(results.slice(0, 6)).toEqual(Array(6).fill("invalid_credentials"));
    expect(results.slice(6)).toEqual(["rate_limited", "rate_limited"]);
    // con la clave correcta también se bloquea (el atacante no distingue acierto de bloqueo): protege la cuenta
    expect(await login(db, config(), { email: "yo@x.com", password: PASS }, "10.0.0.99")).toMatchObject({ ok: false, error: "rate_limited" });
    // otra cuenta no se ve afectada
    await register(db, config(), { email: "otra@x.com", password: PASS }, "9.9.9.8");
    expect(await login(db, config(), { email: "otra@x.com", password: PASS }, "10.0.0.100")).toMatchObject({ ok: true });
    // por IP
    let blocked = 0;
    for (let i = 0; i < 25; i++) {
      const r = await login(db, config(), { email: `u${i}@x.com`, password: "mala-clave-larga" }, "7.7.7.7");
      if (!r.ok && r.error === "rate_limited") blocked++;
    }
    expect(blocked).toBe(5); // 20 permitidos por IP en la ventana
  });

  it("solo agustinbrites@gmail.com reclama los datos legacy: el primer registro cualquiera NO", async () => {
    const c = "11111111-1111-4111-8111-111111111111";
    await ctx.client.exec("delete from users where id <> '" + LEGACY_USER_ID + "'"); // instalación sin cuentas todavía
    await ctx.client.exec(`insert into categories(id,user_id,name) values('${c}','${LEGACY_USER_ID}','Comida')`);
    await ctx.client.exec(`insert into fx_rates(user_id,currency,rate_to_base) values('${LEGACY_USER_ID}','USD',1670)`);
    await ctx.client.exec(`insert into budgets(user_id,scope,monthly_limit) values('${LEGACY_USER_ID}','global',500000)`);

    const first = await register(db, config(), { email: "cualquiera@x.com", password: PASS }, "4.4.4.4");
    expect(first).toMatchObject({ ok: true, claimedLegacy: false });
    expect((await db.select().from(schema.categories)).map((r) => r.userId)).toEqual([LEGACY_USER_ID]); // intacto

    const owner = await register(db, config(), { email: "  AgustinBrites@Gmail.com ", password: PASS }, "4.4.4.5");
    expect(owner).toMatchObject({ ok: true, claimedLegacy: true, user: { email: "agustinbrites@gmail.com" } });
    const id = owner.ok ? owner.user.id : "";
    expect((await db.select().from(schema.categories)).map((r) => r.userId)).toEqual([id]);
    expect((await db.select().from(schema.fxRates)).map((r) => r.userId)).toEqual([id]);
    expect((await db.select().from(schema.budgets)).map((r) => r.userId)).toEqual([id]);
    expect(await db.select().from(schema.categories).where(eq(schema.categories.userId, first.ok ? first.user.id : ""))).toHaveLength(0);
  });

  it("variantes del correo del propietario (alias con +, otro dominio) no reclaman nada", async () => {
    await ctx.client.exec(`insert into categories(id,user_id,name) values('11111111-1111-4111-8111-111111111111','${LEGACY_USER_ID}','Comida')`);
    for (const [i, email] of ["agustinbrites+x@gmail.com", "agustin.brites@gmail.com", "agustinbrites@gmail.com.ar"].entries()) {
      expect(await register(db, config(), { email, password: PASS }, `5.5.5.${i}`)).toMatchObject({ ok: true, claimedLegacy: false });
    }
    expect((await db.select().from(schema.categories)).map((r) => r.userId)).toEqual([LEGACY_USER_ID]);
  });

  it("los datos reclamados ya sincronizan bajo la cuenta nueva (flujo completo)", async () => {
    const r = await register(db, config(), { email: "yo@x.com", password: PASS }, "6.6.6.6");
    if (!r.ok) throw new Error("registro");
    const id = "22222222-2222-4222-8222-222222222222", T = "2026-01-01T00:00:00.000Z";
    const out = await processSyncBody(db, r.user.id, { ops: [{ opId: "33333333-3333-4333-8333-333333333333", operation: "create", entity: "category", entityId: id, createdAt: T, payload: { id, name: "Comida", createdAt: T, updatedAt: T, deletedAt: null } }] });
    expect(out.status === 200 && out.body.results[0]?.status).toBe("applied");
  });
});

describe("sesiones y cookie", () => {
  it("el token se guarda hasheado, la sesión se valida y se destruye", async () => {
    const { token } = await createSession(db, ctx.userId);
    const [row] = await db.select().from(schema.sessions);
    expect(row?.id).toBe(hashToken(token));
    expect(row?.id).not.toBe(token);
    expect(await findSession(db, token)).toEqual({ id: ctx.userId, email: "a@example.com", role: "user", displayName: null });
    await destroySession(db, token);
    expect(await findSession(db, token)).toBeNull();
  });
  it("tokens inventados, mal formados o vencidos no autentican", async () => {
    expect(await findSession(db, "x".repeat(43))).toBeNull();
    expect(await findSession(db, "corto")).toBeNull();
    expect(await findSession(db, "' or 1=1 --")).toBeNull();
    const { token } = await createSession(db, ctx.userId);
    await ctx.client.exec("update sessions set expires_at = now() - interval '1 second'");
    expect(await findSession(db, token)).toBeNull();
  });
  it("una sesión con menos de la mitad de vida se renueva", async () => {
    const { token } = await createSession(db, ctx.userId);
    await ctx.client.exec("update sessions set expires_at = now() + interval '1 day'");
    expect(await findSession(db, token)).not.toBeNull();
    const { rows } = await ctx.client.query<{ days: number }>("select extract(epoch from (expires_at - now()))/86400 as days from sessions");
    expect(Number(rows[0]?.days)).toBeGreaterThan(29);
  });
  it("la cookie: HttpOnly + SameSite=Lax, Secure y __Host- solo en producción", () => {
    expect(sessionCookie(config(), "tok", 10)).toBe("gs_session=tok; Path=/; HttpOnly; SameSite=Lax; Max-Age=10");
    const prod = config({ production: true, cookieName: "__Host-gs_session" });
    expect(sessionCookie(prod, "tok", 10)).toBe("__Host-gs_session=tok; Path=/; HttpOnly; SameSite=Lax; Max-Age=10; Secure");
    expect(clearedSessionCookie(prod)).toContain("Max-Age=0");
    expect(readCookie("a=1; gs_session=tok; b=2", "gs_session")).toBe("tok");
    expect(readCookie("a=1", "gs_session")).toBeNull();
    expect(readCookie(null, "gs_session")).toBeNull();
  });
});

describe("limitador (ventana fija en Postgres)", () => {
  it("cuenta, bloquea, informa retryAfter y reinicia al vencer la ventana", async () => {
    const key = limiterKey(SECRET, "t", "valor");
    expect(key).not.toContain("valor");
    expect((await rateLimit(db, key, 3, 60)).allowed).toBe(true);
    await rateLimit(db, key, 3, 60);
    expect((await rateLimit(db, key, 3, 60)).allowed).toBe(true);
    const blocked = await rateLimit(db, key, 3, 60);
    expect(blocked).toMatchObject({ allowed: false, count: 4 });
    expect(blocked.retryAfter).toBeGreaterThan(0);
    expect(blocked.retryAfter).toBeLessThanOrEqual(60);
    await ctx.client.exec("update rate_limits set window_start = now() - interval '61 seconds'");
    expect(await rateLimit(db, key, 3, 60)).toMatchObject({ allowed: true, count: 1 });
  });
  it("es atómico bajo concurrencia: nunca deja pasar de más", async () => {
    const key = limiterKey(SECRET, "c", "x");
    const rs = await Promise.all(Array.from({ length: 12 }, () => rateLimit(db, key, 5, 60)));
    expect(rs.filter((r) => r.allowed)).toHaveLength(5);
  });
});

describe("validación de la petición", () => {
  const req = (headers: Record<string, string>, body?: BodyInit) => new Request("https://app.example.com/api/x", { method: "POST", headers, body });
  it("mismo origen: Origin igual al host; cross-origin y 'null' se rechazan", () => {
    expect(isSameOrigin(req({ host: "app.example.com", origin: "https://app.example.com" }), true)).toBe(true);
    expect(isSameOrigin(req({ host: "app.example.com", origin: "https://evil.com" }), true)).toBe(false);
    expect(isSameOrigin(req({ host: "app.example.com", origin: "https://app.example.com.evil.com" }), true)).toBe(false);
    expect(isSameOrigin(req({ host: "app.example.com", origin: "null" }), true)).toBe(false);
    expect(isSameOrigin(req({ host: "app.example.com", origin: "basura" }), true)).toBe(false);
    expect(isSameOrigin(req({ "x-forwarded-host": "app.example.com", host: "interno", origin: "https://app.example.com" }), true)).toBe(true);
  });
  it("sin Origin: solo con Sec-Fetch-Site seguro; sin nada, solo fuera de producción", () => {
    expect(isSameOrigin(req({ host: "a.com", "sec-fetch-site": "same-origin" }), true)).toBe(true);
    expect(isSameOrigin(req({ host: "a.com", "sec-fetch-site": "cross-site" }), true)).toBe(false);
    expect(isSameOrigin(req({ host: "a.com", "sec-fetch-site": "same-site" }), true)).toBe(false);
    expect(isSameOrigin(req({ host: "a.com" }), true)).toBe(false);
    expect(isSameOrigin(req({ host: "a.com" }), false)).toBe(true);
  });
  it("IP del cliente: primer valor de x-forwarded-for", () => {
    expect(clientIp(req({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" }))).toBe("1.2.3.4");
    expect(clientIp(req({}))).toBe("unknown");
  });
  it("readJson: exige JSON, limita el tamaño real (aunque mienta Content-Length) y valida sintaxis", async () => {
    const json = { "content-type": "application/json" };
    expect(await readJson(req({ ...json }, '{"a":1}'))).toEqual({ ok: true, value: { a: 1 } });
    expect(await readJson(req({ "content-type": "text/plain" }, "{}"))).toMatchObject({ ok: false, status: 415 });
    expect(await readJson(req({ ...json }, "{no"))).toMatchObject({ ok: false, status: 400 });
    expect(await readJson(req({ ...json, "content-length": "99999999" }, "{}"))).toMatchObject({ ok: false, status: 413 });
    expect(await readJson(req({ ...json }, JSON.stringify({ x: "y".repeat(500) })), 100)).toMatchObject({ ok: false, status: 413 });
  });
});
