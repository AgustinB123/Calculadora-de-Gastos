import { createSyncDb } from "@/db";
import type { AppDb } from "@/db/types";
import { clientIp, isSameOrigin } from "@/security/request";
import { loadAuthConfig, type AuthConfig } from "./config";
import { limiterKey, rateLimit } from "./ratelimit";
import { findSession, readCookie, type SessionUser } from "./session";

export const noStore = { "Cache-Control": "no-store" } as const;
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...noStore, ...headers } });

export const SYNC_RATE = { limit: 240, window: 60 }; // por usuario y minuto: holgado para el uso normal (lotes de ≤50 cada ~30 s)

export type Guarded =
  | { ok: true; config: AuthConfig; db: AppDb; close: () => Promise<void>; user: SessionUser | null; ip: string }
  | { ok: false; response: Response };

/**
 * Entrada común de las rutas: configuración, origen, base de datos y sesión.
 * Devuelve `close` para liberar el pool: la ruta debe llamarlo en `finally`.
 */
export async function guard(request: Request, opts: { mutating: boolean; requireUser: boolean }): Promise<Guarded> {
  const loaded = loadAuthConfig();
  if (!loaded.ok) {
    console.error("[auth] configuración inválida:", loaded.reason);
    return { ok: false, response: json({ error: "not_configured" }, 503) };
  }
  const { config } = loaded;
  if (!process.env.DATABASE_URL) return { ok: false, response: json({ error: "not_configured" }, 503) };
  if (opts.mutating && !isSameOrigin(request, config.production)) {
    return { ok: false, response: json({ error: "forbidden_origin" }, 403) };
  }

  const ip = clientIp(request);
  const { db, close } = createSyncDb();
  try {
    const token = readCookie(request.headers.get("cookie"), config.cookieName);
    const user = token ? await findSession(db, token) : null;
    if (opts.requireUser && !user) {
      await close();
      return { ok: false, response: json({ error: "unauthorized" }, 401) };
    }
    return { ok: true, config, db, close, user, ip };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Limitador por usuario autenticado. Devuelve una respuesta 429 si se excedió. */
export async function limitUser(db: AppDb, config: AuthConfig, userId: string, scope: string, limit: { limit: number; window: number }): Promise<Response | null> {
  const r = await rateLimit(db, limiterKey(config.secret, scope, userId), limit.limit, limit.window);
  return r.allowed ? null : json({ error: "rate_limited", retryAfter: r.retryAfter }, 429, { "Retry-After": String(r.retryAfter) });
}
