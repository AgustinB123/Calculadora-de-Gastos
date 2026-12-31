import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { LEGACY_USER_ID, budgets, categories, entityAliases, expenses, fxRates, subcategories, syncQueue, users } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { isOwnerEmail } from "@/domain";
import type { AuthConfig } from "./config";
import { checkPasswordPolicy, dummyHash, hashPassword, verifyPassword, type PasswordProblem } from "./password";
import { limiterKey, rateLimit } from "./ratelimit";
import { createSession, type SessionUser } from "./session";

export const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().max(1024),
});

/** El login acepta además el usuario fijo "admin" (que no es un correo). El registro sigue exigiendo un correo válido. */
export const ADMIN_LOGIN = "admin";
export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.union([z.literal(ADMIN_LOGIN), z.email().max(254)])),
  password: z.string().max(1024),
});

export type AuthFailure =
  | { ok: false; status: 400; error: "invalid_input" }
  | { ok: false; status: 400; error: "weak_password"; problem: PasswordProblem }
  | { ok: false; status: 401; error: "invalid_credentials" }
  | { ok: false; status: 409; error: "email_taken" }
  | { ok: false; status: 429; error: "rate_limited"; retryAfter: number };

export type AuthSuccess = { ok: true; user: SessionUser; token: string; maxAge: number; claimedLegacy?: boolean };

const LOGIN_IP = { limit: 20, window: 15 * 60 };
const LOGIN_EMAIL = { limit: 6, window: 15 * 60 };
const REGISTER_IP = { limit: 5, window: 60 * 60 };

async function limited(db: AppDb, config: AuthConfig, checks: { scope: string; value: string; limit: number; window: number }[]): Promise<AuthFailure | null> {
  for (const c of checks) {
    const r = await rateLimit(db, limiterKey(config.secret, c.scope, c.value), c.limit, c.window);
    if (!r.allowed) return { ok: false, status: 429, error: "rate_limited", retryAfter: r.retryAfter };
  }
  return null;
}

/** Tablas con datos del usuario: lo que creó el usuario "legacy" antes de existir las cuentas pasa a la primera cuenta. */
const OWNED_TABLES = [categories, subcategories, expenses, fxRates, syncQueue, entityAliases, budgets] as const;

export async function register(db: AppDb, config: AuthConfig, input: unknown, ip: string): Promise<AuthSuccess | AuthFailure> {
  const parsed = credentialsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, status: 400, error: "invalid_input" };
  const { email, password } = parsed.data;

  const blocked = await limited(db, config, [{ scope: "register-ip", value: ip, ...REGISTER_IP }]);
  if (blocked) return blocked;

  const problem = checkPasswordPolicy(password, email);
  if (problem) return { ok: false, status: 400, error: "weak_password", problem };

  const passwordHash = await hashPassword(password);
  const id = randomUUID();

  const outcome = await db.transaction(async (tx) => {
    // Serializa registros simultáneos: solo uno puede ser "el primero" y reclamar los datos previos.
    await tx.execute(sql`select pg_advisory_xact_lock(7001)`);
    const [existing] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing) return "taken" as const;

    await tx.insert(users).values({ id, email, passwordHash });
    // Registro abierto, pero los datos de antes de existir las cuentas solo los reclama el propietario.
    if (isOwnerEmail(email)) {
      for (const table of OWNED_TABLES) await tx.update(table).set({ userId: id }).where(eq(table.userId, LEGACY_USER_ID));
      return "owner" as const;
    }
    return "created" as const;
  });
  if (outcome === "taken") return { ok: false, status: 409, error: "email_taken" };

  const session = await createSession(db, id);
  return { ok: true, user: { id, email, role: "user", displayName: null }, ...session, claimedLegacy: outcome === "owner" };
}

export async function login(db: AppDb, config: AuthConfig, input: unknown, ip: string): Promise<AuthSuccess | AuthFailure> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) return { ok: false, status: 400, error: "invalid_input" };
  const { email, password } = parsed.data;

  const blocked = await limited(db, config, [
    { scope: "login-ip", value: ip, ...LOGIN_IP },
    { scope: "login-email", value: email, ...LOGIN_EMAIL },
  ]);
  if (blocked) return blocked;

  const [user] = await db.select({ id: users.id, passwordHash: users.passwordHash, role: users.role, displayName: users.displayName }).from(users).where(eq(users.email, email)).limit(1);
  // Siempre se calcula un hash: el tiempo de respuesta no distingue "correo inexistente" de "contraseña incorrecta".
  const valid = await verifyPassword(password, user?.passwordHash ?? (await dummyHash()));
  if (!user || !valid) return { ok: false, status: 401, error: "invalid_credentials" };

  const session = await createSession(db, user.id);
  return { ok: true, user: { id: user.id, email, role: user.role, displayName: user.displayName }, ...session };
}
