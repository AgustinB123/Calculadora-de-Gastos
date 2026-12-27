"use client";

import { useMemo } from "react";
import { BASE_CURRENCY, currentMonth, formatMoney } from "@/domain";
import { useBudgetProgress, useCategories } from "@/offline/hooks";

/** Avisos del mes en curso: visibles en todas las pestañas al llegar al 80 % y al 100 %. */
export function BudgetAlerts() {
  const month = useMemo(() => currentMonth(), []);
  const progress = useBudgetProgress(month);
  const categories = useCategories();
  const names = new Map((categories ?? []).map((c) => [c.id, c.name]));

  const alerts = (progress ?? []).filter((p) => p.level !== "ok");
  if (alerts.length === 0) return null;

  return (
    <div className="space-y-1 px-4 pt-2" role="region" aria-label="Alertas de presupuesto">
      {alerts.map((p) => {
        const label = p.categoryId === null ? "presupuesto mensual" : `presupuesto de ${names.get(p.categoryId) ?? "categoría"}`;
        const exceeded = p.level === "exceeded";
        return (
          <p key={p.categoryId ?? "global"} className={`pop rounded-xl px-3 py-2 text-sm font-medium ${exceeded ? "bg-bad-bg text-bad" : "bg-warn-bg text-yellow"}`}>
            {exceeded ? "⛔ Superaste el " : "⚠️ Llegaste al 80 % del "}
            {label}: {formatMoney(p.spent, BASE_CURRENCY)} de {formatMoney(p.monthlyLimit, BASE_CURRENCY)}
          </p>
        );
      })}
    </div>
  );
}
