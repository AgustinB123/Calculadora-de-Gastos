"use client";

import { quotaExceededMessage } from "@/domain";
import { useQuota } from "@/offline/hooks";

/** Contador de gastos del servidor: "145 / 200 gastos" o "Sin límite". No se muestra sin sesión. */
export function QuotaBadge() {
  const quota = useQuota();
  if (!quota) return null;
  const full = quota.limit !== null && quota.used >= quota.limit;
  const near = quota.limit !== null && quota.used >= quota.limit * 0.9;
  const tone = full ? "bg-bad-bg text-bad" : near ? "bg-warn-bg text-yellow" : "bg-surface-2 text-muted";
  return (
    <span
      className={`rounded-full px-2.5 py-1 text-xs font-semibold ${tone}`}
      title={quota.limit === null ? "Tu cuenta no tiene tope de gastos" : "Gastos activos guardados en el servidor"}
    >
      {quota.limit === null ? "Sin límite" : `${quota.used} / ${quota.limit} gastos`}
    </span>
  );
}

/** Aviso en el formulario cuando el servidor ya no aceptaría un gasto nuevo. */
export function QuotaNotice() {
  const quota = useQuota();
  if (!quota || quota.limit === null || quota.used < quota.limit) return null;
  return (
    <p role="alert" className="mb-3 rounded-xl bg-bad-bg px-3 py-2 text-sm font-medium text-bad">
      {quotaExceededMessage(quota.limit)} Los nuevos se guardan acá pero el servidor los rechaza hasta que liberes cupo.
    </p>
  );
}
