import { guard, json, limitUser } from "@/auth/http";
import type { AppDb } from "@/db/types";
import { describeDbError } from "@/sync/errors";
import type { ServiceResult } from "./service";

const SHARED_RATE = { limit: 120, window: 60 };

interface Ctx {
  db: AppDb;
  userId: string;
  request: Request;
}

/**
 * Envoltorio común de las rutas de gastos compartidos: exige sesión (401 sin ella), valida origen en lo que escribe,
 * aplica límite por usuario y traduce errores. La ruta solo ve `userId` de la sesión, nunca uno enviado por el cliente.
 */
export async function handle(request: Request, opts: { mutating: boolean; scope?: string; rate?: { limit: number; window: number } }, run: (ctx: Ctx) => Promise<Response>): Promise<Response> {
  const g = await guard(request, { mutating: opts.mutating, requireUser: true });
  if (!g.ok) return g.response;
  try {
    const limited = await limitUser(g.db, g.config, g.user!.id, opts.scope ?? "shared", opts.rate ?? SHARED_RATE);
    if (limited) return limited;
    return await run({ db: g.db, userId: g.user!.id, request });
  } catch (error) {
    const info = describeDbError(error);
    console.error("[shared] fallo", { kind: info.kind, code: info.code, message: info.message });
    return json({ error: "server_error", kind: info.kind, ...(info.hint ? { hint: info.hint } : {}) }, 500);
  } finally {
    await g.close();
  }
}

export const respond = <T>(result: ServiceResult<T>, okStatus = 200): Response =>
  result.ok ? json(result.value, okStatus) : json({ error: result.error }, result.status);
