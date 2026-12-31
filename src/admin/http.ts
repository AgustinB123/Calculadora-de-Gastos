import { guard, json, limitUser } from "@/auth/http";
import { hashToken, readCookie } from "@/auth/session";
import type { AppDb } from "@/db/types";
import { describeDbError } from "@/sync/errors";

const ADMIN_RATE = { limit: 60, window: 60 };

interface Ctx {
  db: AppDb;
  admin: { id: string; email: string };
  /** Id (hash) de la sesión en uso: sirve para no cerrársela al propio admin al cambiar su contraseña. */
  sessionId: string | null;
}

/**
 * Envoltorio de las rutas /api/admin: 401 sin sesión, 403 si la cuenta no es admin (el rol se lee de la base en cada
 * pedido, así que quitarle el rol o borrarla surte efecto al instante), origen validado en lo que escribe y límite por usuario.
 */
export async function adminHandle(request: Request, opts: { mutating: boolean }, run: (ctx: Ctx) => Promise<Response>): Promise<Response> {
  const g = await guard(request, { mutating: opts.mutating, requireUser: true });
  if (!g.ok) return g.response;
  try {
    if (g.user!.role !== "admin") return json({ error: "forbidden" }, 403);
    const limited = await limitUser(g.db, g.config, g.user!.id, "admin", ADMIN_RATE);
    if (limited) return limited;
    const token = readCookie(request.headers.get("cookie"), g.config.cookieName);
    return await run({ db: g.db, admin: { id: g.user!.id, email: g.user!.email }, sessionId: token ? hashToken(token) : null });
  } catch (error) {
    const info = describeDbError(error);
    console.error("[admin] fallo", { kind: info.kind, code: info.code, message: info.message });
    return json({ error: "server_error", kind: info.kind }, 500);
  } finally {
    await g.close();
  }
}
