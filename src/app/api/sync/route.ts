import { json, guard, limitUser, SYNC_RATE } from "@/auth/http";
import { describeDbError } from "@/sync/errors";
import { pullData } from "@/sync/pull";
import { processSyncBody } from "@/sync/server";
import { toIsoTimestamp } from "@/sync/timestamps";
import { readJson } from "@/security/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

const PULL_RATE = { limit: 60, window: 60 };

/**
 * Descarga (pull): devuelve los datos del usuario de la sesión (gastos, categorías, detalles, cotizaciones y presupuestos,
 * con tombstones). Sin sesión: 401 y ningún dato. `?since=<ISO>` es opcional (ver `pullData`).
 */
export async function GET(request: Request) {
  const g = await guard(request, { mutating: false, requireUser: true });
  if (!g.ok) return g.response;

  try {
    const rawSince = new URL(request.url).searchParams.get("since");
    const since = rawSince === null ? null : toIsoTimestamp(rawSince);
    if (rawSince !== null && since === null) return json({ error: "invalid_request" }, 400);

    const limited = await limitUser(g.db, g.config, g.user!.id, "pull", PULL_RATE);
    if (limited) return limited;

    return json(await pullData(g.db, g.user!.id, since));
  } catch (error) {
    const info = describeDbError(error);
    console.error("[sync] fallo al descargar", { kind: info.kind, code: info.code, message: info.message });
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
