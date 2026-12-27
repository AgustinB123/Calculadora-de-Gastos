import { json, guard, limitUser, SYNC_RATE } from "@/auth/http";
import { describeDbError } from "@/sync/errors";
import { processSyncBody } from "@/sync/server";
import { readJson } from "@/security/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

/** Sync del usuario autenticado: toda lectura/escritura queda aislada por `user_id` de la sesión (nunca del cuerpo). */
export async function POST(request: Request) {
  const g = await guard(request, { mutating: true, requireUser: true });
  if (!g.ok) return g.response;

  try {
    const body = await readJson(request);
    if (!body.ok) return json({ error: body.error }, body.status);

    const limited = await limitUser(g.db, g.config, g.user!.id, "sync", SYNC_RATE);
    if (limited) return limited;

    const result = await processSyncBody(g.db, g.user!.id, body.value);
    return json(result.body, result.status);
  } catch (error) {
    // Siempre al log con el detalle real; al cliente solo la clase de fallo (y el detalle crudo fuera de producción).
    const info = describeDbError(error);
    console.error("[sync] fallo al aplicar el lote", { kind: info.kind, code: info.code, message: info.message });
    return json(
      {
        error: "server_error",
        kind: info.kind,
        ...(info.hint ? { hint: info.hint } : {}),
        ...(process.env.NODE_ENV !== "production" ? { detail: { code: info.code, message: info.message } } : {}),
      },
      500,
    );
  } finally {
    await g.close();
  }
}
