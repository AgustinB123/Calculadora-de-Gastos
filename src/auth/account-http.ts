import { guard, json } from "./http";
import { hashToken, readCookie } from "./session";
import type { AppDb } from "@/db/types";
import { describeDbError } from "@/sync/errors";
import { limitUser } from "./http";
import type { AuthConfig } from "./config";
import type { AccountResult } from "./account";

interface Ctx {
  db: AppDb;
  config: AuthConfig;
  userId: string;
  sessionId: string | null;
}

/** Rutas de /api/account: exigen sesión (401), validan origen al escribir y limitan pedidos por usuario. */
export async function accountHandle(request: Request, opts: { mutating: boolean }, run: (ctx: Ctx) => Promise<Response>): Promise<Response> {
  const g = await guard(request, { mutating: opts.mutating, requireUser: true });
  if (!g.ok) return g.response;
  try {
    const limited = await limitUser(g.db, g.config, g.user!.id, "account", { limit: 60, window: 60 });
    if (limited) return limited;
    const token = readCookie(request.headers.get("cookie"), g.config.cookieName);
    return await run({ db: g.db, config: g.config, userId: g.user!.id, sessionId: token ? hashToken(token) : null });
  } catch (error) {
    const info = describeDbError(error);
    console.error("[account] fallo", { kind: info.kind, code: info.code, message: info.message });
    return json({ error: "server_error", kind: info.kind }, 500);
  } finally {
    await g.close();
  }
}

export const accountRespond = <T>(result: AccountResult<T>): Response =>
  result.ok
    ? json(result.value)
    : json({ error: result.error, ...(result.problem ? { problem: result.problem } : {}), ...(result.retryAfter ? { retryAfter: result.retryAfter } : {}) }, result.status, result.retryAfter ? { "Retry-After": String(result.retryAfter) } : {});
