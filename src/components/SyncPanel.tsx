"use client";

import { formatDate } from "@/domain";
import { useQueueCounts, useQueueErrors, useSyncState } from "@/offline/hooks";
import { requeueErrors, type SyncOutcome } from "@/offline/sync-engine";
import type { PullOutcome } from "@/offline/pull";
import { triggerPull, triggerSync } from "@/offline/sync-worker";
import { getLocalDb } from "@/offline/db";
import { ghostBtn, primaryBtn } from "./ui";

const OUTCOME_TEXT: Record<SyncOutcome, string> = {
  idle: "Todo al día: no había nada para enviar.",
  done: "Sincronización completa.",
  offline: "Sin conexión con el servidor. Se reintenta solo con espera creciente.",
  server_error: "El servidor no respondió bien. Se reintenta solo.",
  auth: "Iniciá sesión para sincronizar: tus cambios se guardan en este dispositivo mientras tanto.",
  not_configured: "El servidor todavía no está configurado (DATABASE_URL / AUTH_SECRET).",
};

const PULL_TEXT: Record<PullOutcome, string> = {
  done: "Datos al día con la nube.",
  offline: "Sin conexión con el servidor.",
  server_error: "El servidor no respondió bien. Probá de nuevo en un momento.",
  auth: "Iniciá sesión para traer tus datos.",
  not_configured: "El servidor todavía no está configurado (DATABASE_URL / AUTH_SECRET).",
  conflict: "Este dispositivo tiene datos de otra cuenta: no se descargó nada.",
};

export function SyncPanel() {
  const counts = useQueueCounts();
  const errors = useQueueErrors();
  const sync = useSyncState();

  return (
    <section className="space-y-5">
      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="text-sm text-muted">Cambios pendientes de enviar</div>
        <div className="text-3xl font-semibold">{counts?.pending ?? 0}</div>
        <button className={`${primaryBtn} mt-3 w-full`} disabled={sync.running} onClick={() => void triggerSync()}>
          {sync.running ? "Sincronizando…" : "Sincronizar ahora"}
        </button>
        {sync.report && (
          <p className="mt-3 text-sm text-muted" role="status">
            {OUTCOME_TEXT[sync.report.outcome]}
            {sync.report.detail && ` ${sync.report.detail}`}
            {sync.report.sent > 0 && ` Enviadas ${sync.report.sent} · confirmadas ${sync.report.synced} · rechazadas ${sync.report.rejected}.`}
            {sync.finishedAt && ` (${formatDate(sync.finishedAt)})`}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-line bg-surface p-4">
        <div className="font-medium">Traer de la nube</div>
        <p className="mt-1 text-xs text-muted">Descarga todos tus gastos, categorías y presupuestos de tu cuenta. Útil en un celular nuevo o después de limpiar el navegador. No pisa lo que todavía no enviaste.</p>
        <button className={`${ghostBtn} mt-3 w-full`} disabled={sync.pulling} onClick={() => void triggerPull()}>
          {sync.pulling ? "Descargando…" : "Actualizar / Traer de la nube"}
        </button>
        {sync.pullReport && (
          <p className="mt-3 text-sm text-muted" role="status">
            {PULL_TEXT[sync.pullReport.outcome]}
            {sync.pullReport.outcome === "done" && ` Nuevos: ${sync.pullReport.added} · actualizados: ${sync.pullReport.updated}.`}
            {sync.pullReport.detail && ` ${sync.pullReport.detail}`}
          </p>
        )}
      </div>

      {errors && errors.length > 0 && (
        <div className="rounded-xl border border-bad/40 bg-bad-bg p-4">
          <div className="font-medium text-bad">{errors.length} operación(es) con error</div>
          <ul className="mt-2 space-y-1 text-sm text-bad">
            {errors.slice(0, 5).map((item) => (
              <li key={item.opId}>
                {item.entity} · {item.operation}: {item.lastError ?? "error"}
              </li>
            ))}
          </ul>
          <button className={`${ghostBtn} mt-3`} onClick={() => void requeueErrors(getLocalDb()).then(() => triggerSync())}>
            Reintentar errores
          </button>
        </div>
      )}

    </section>
  );
}
