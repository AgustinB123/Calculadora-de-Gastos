import { createHash, randomBytes } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import { sessions, users } from "@/db/schema";
import type { AppDb } from "@/db/types";
import type { AuthConfig } from "./config";

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const REFRESH_WHEN_BELOW_SECONDS = 15 * 24 * 60 * 60;

export type Role = "user" | "admin";

export interface SessionUser {
  id: string;
  email: string;
  role: Role;
  displayName: string | null;
}

/** Solo se guarda el hash: con un volcado de la base no se pueden reutilizar las sesiones. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

export async function createSession(db: AppDb, userId: string): Promise<{ token: string; maxAge: number }> {
  const token = newToken();
  await db.insert(sessions).values({
    id: hashToken(token),
    userId,
    expiresAt: sql`now() + make_interval(secs => ${SESSION_TTL_SECONDS}::double precision)` as unknown as string,
  });
  // Limpieza oportunista de sesiones vencidas (evita una tarea programada).
  await db.delete(sessions).where(lt(sessions.expiresAt, sql`now()`));
  return { token, maxAge: SESSION_TTL_SECONDS };
}

/** Devuelve el usuario de una sesión vigente y la renueva si le queda menos de la mitad de vida. */
export async function findSession(db: AppDb, token: string): Promise<SessionUser | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const id = hashToken(token);
  const [row] = await db
    .select({
      userId: sessions.userId,
      email: users.email,
      role: users.role,
      displayName: users.displayName,
      remaining: sql<number>`extract(epoch from (${sessions.expiresAt} - now()))`,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), sql`${sessions.expiresAt} > now()`))
    .limit(1);
  if (!row) return null;
  if (Number(row.remaining) < REFRESH_WHEN_BELOW_SECONDS) {
    await db
      .update(sessions)
      .set({ expiresAt: sql`now() + make_interval(secs => ${SESSION_TTL_SECONDS}::double precision)` as unknown as string })
      .where(eq(sessions.id, id));
  }
  return { id: row.userId, email: row.email, role: row.role, displayName: row.displayName };
}

export async function destroySession(db: AppDb, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

// ---------- Cookie ----------

export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

/** HttpOnly (JS no la lee), SameSite=Lax (no viaja en POST de otros sitios), Secure en producción. */
export function sessionCookie(config: AuthConfig, token: string, maxAge: number): string {
  return [`${config.cookieName}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`, ...(config.production ? ["Secure"] : [])].join("; ");
}
export const clearedSessionCookie = (config: AuthConfig) => sessionCookie(config, "", 0);
