import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { users, sessions } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { isOwnerEmail } from "@/domain";
import type { AuthConfig } from "./config";
import { checkPasswordPolicy, dummyHash, hashPassword, verifyPassword, type PasswordProblem } from "./password";
import { limiterKey, rateLimit } from "./ratelimit";

export const NAME_PLACEHOLDER = "-";
type FailStatus = 400 | 403 | 404 | 409 | 429;
export type AccountResult<T> = { ok: true; value: T } | { ok: false; status: FailStatus; error: string; problem?: PasswordProblem; retryAfter?: number };
const fail = (status: FailStatus, error: string, extra: { problem?: PasswordProblem; retryAfter?: number } = {}): { ok: false; status: FailStatus; error: string; problem?: PasswordProblem; retryAfter?: number } => ({ ok: false, status, error, ...extra });

export interface ProfileView {
  email: string;
  firstName: string;
  lastName: string;
  /** El correo del dueño y el de la cuenta admin no se pueden cambiar (ver `changeEmail`). */
  emailLocked: boolean;
}

const isLocked = (email: string, role: string) => role === "admin" || isOwnerEmail(email);

export async function getProfile(db: AppDb, userId: string): Promise<ProfileView | null> {
  const [u] = await db.select({ email: users.email, firstName: users.firstName, lastName: users.lastName, role: users.role }).from(users).where(eq(users.id, userId)).limit(1);
  return u ? { email: u.email, firstName: u.firstName, lastName: u.lastName, emailLocked: isLocked(u.email, u.role) } : null;
}

// Letras (con tildes), espacios, apóstrofes, guiones y puntos: sin caracteres de control ni marcado.
const nameField = z
  .string()
  .trim()
  .max(40)
  .regex(/^[\p{L}\p{M}][\p{L}\p{M}\s'’.-]*$|^$/u)
  .transform((v) => v.replace(/\s+/g, " "));
const profileSchema = z.object({ firstName: nameField, lastName: nameField }).partial().refine((v) => Object.keys(v).length > 0);

/** Vaciar un campo lo deja en "-" (sin completar). */
export async function updateProfile(db: AppDb, userId: string, raw: unknown): Promise<AccountResult<ProfileView>> {
  const parsed = profileSchema.safeParse(raw);
  if (!parsed.success) return fail(400, "invalid_input");
  const { firstName, lastName } = parsed.data;
  await db
    .update(users)
    .set({ ...(firstName !== undefined && { firstName: firstName || NAME_PLACEHOLDER }), ...(lastName !== undefined && { lastName: lastName || NAME_PLACEHOLDER }) })
    .where(eq(users.id, userId));
  const profile = await getProfile(db, userId);
  return profile ? { ok: true, value: profile } : fail(404, "not_found");
}

const PASSWORD_ATTEMPTS = { limit: 8, window: 15 * 60 };

/** Pide la contraseña actual: un robo de sesión no alcanza para cambiar correo o clave. Limitado por intentos. */
async function confirmPassword(db: AppDb, config: AuthConfig, userId: string, password: string): Promise<AccountResult<{ email: string; role: string }>> {
  const r = await rateLimit(db, limiterKey(config.secret, "account-password", userId), PASSWORD_ATTEMPTS.limit, PASSWORD_ATTEMPTS.window);
  if (!r.allowed) return fail(429, "rate_limited", { retryAfter: r.retryAfter });
  const [u] = await db.select({ email: users.email, role: users.role, passwordHash: users.passwordHash }).from(users).where(eq(users.id, userId)).limit(1);
  const valid = await verifyPassword(password, u?.passwordHash ?? (await dummyHash()));
  if (!u) return fail(404, "not_found");
  return valid ? { ok: true, value: { email: u.email, role: u.role } } : fail(403, "wrong_password");
}

const emailSchema = z.object({ email: z.string().trim().toLowerCase().pipe(z.email().max(254)), currentPassword: z.string().max(1024) });

/**
 * Cambia el correo (con la contraseña actual). Las sesiones siguen abiertas. Los gastos compartidos y las amistades
 * se guardan por id de usuario, así que los demás ven el correo nuevo automáticamente. El correo anterior queda libre:
 * se puede volver a poner el mismo más adelante (si nadie lo tomó mientras tanto).
 * Bloqueado para el correo del dueño (da cupo sin límite: no se puede asignar a otra cuenta ni quitar de la suya) y para
 * la cuenta admin (la siembra la identifica por su usuario).
 */
export async function changeEmail(db: AppDb, config: AuthConfig, userId: string, raw: unknown): Promise<AccountResult<{ email: string; changed: boolean }>> {
  const parsed = emailSchema.safeParse(raw);
  if (!parsed.success) return fail(400, "invalid_input");
  const { email, currentPassword } = parsed.data;
  const ok = await confirmPassword(db, config, userId, currentPassword);
  if (!ok.ok) return ok;
  if (isLocked(ok.value.email, ok.value.role)) return fail(409, "email_locked");
  if (email === ok.value.email) return { ok: true, value: { email, changed: false } };
  if (isOwnerEmail(email)) return fail(409, "email_reserved");

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(7001)`); // el mismo candado que el registro: nadie toma el correo a la vez
    const [taken] = await tx.select({ id: users.id }).from(users).where(and(eq(users.email, email), ne(users.id, userId))).limit(1);
    if (taken) return fail(409, "email_taken");
    await tx.update(users).set({ email }).where(eq(users.id, userId));
    return { ok: true as const, value: { email, changed: true } };
  });
}

const passwordSchema = z.object({ currentPassword: z.string().max(1024), newPassword: z.string().max(1024) });

/** Cambia la contraseña (con la actual) y cierra las demás sesiones de la cuenta; la actual sigue abierta. */
export async function changePassword(db: AppDb, config: AuthConfig, userId: string, raw: unknown, keepSessionId: string | null): Promise<AccountResult<{ sessionsRevoked: number }>> {
  const parsed = passwordSchema.safeParse(raw);
  if (!parsed.success) return fail(400, "invalid_input");
  const ok = await confirmPassword(db, config, userId, parsed.data.currentPassword);
  if (!ok.ok) return ok;
  const problem = checkPasswordPolicy(parsed.data.newPassword, ok.value.email);
  if (problem) return fail(400, "weak_password", { problem });
  const passwordHash = await hashPassword(parsed.data.newPassword);
  return db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, userId));
    const gone = await tx
      .delete(sessions)
      .where(keepSessionId ? and(eq(sessions.userId, userId), ne(sessions.id, keepSessionId)) : eq(sessions.userId, userId))
      .returning({ id: sessions.id });
    return { ok: true as const, value: { sessionsRevoked: gone.length } };
  });
}
