"use client";

import { useMemo, useState } from "react";
import {
  BASE_CURRENCY,
  currentMonth,
  expensesInMonth,
  formatMoney,
  isSameMonth,
  monthLabel,
  shiftMonth,
  summarize,
} from "@/domain";
import { useBudgetProgress, useCategories, useExpenses } from "@/offline/hooks";
import { Sparkle } from "./art";
import { BudgetBar } from "./BudgetBar";
import { ghostBtn } from "./ui";

export function Dashboard() {
  const [month, setMonth] = useState(currentMonth);
  const expenses = useExpenses();
  const categories = useCategories();
  const budgets = useBudgetProgress(month);

  const monthExpenses = useMemo(() => expensesInMonth(expenses ?? [], month), [expenses, month]);
  const summary = useMemo(() => summarize(monthExpenses), [monthExpenses]);
  const names = useMemo(() => new Map((categories ?? []).map((c) => [c.id, c.name])), [categories]);
  const isCurrent = isSameMonth(month, currentMonth());

  if (expenses === undefined) return <p className="p-4 text-muted">Cargando…</p>;
  const maxCategory = summary.byCategory[0]?.base ?? 0;

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <button className={ghostBtn} aria-label="Mes anterior" onClick={() => setMonth((m) => shiftMonth(m, -1))}>‹</button>
        <h2 className="text-lg font-semibold first-letter:uppercase">{monthLabel(month)}</h2>
        <button className={ghostBtn} aria-label="Mes siguiente" disabled={isCurrent} onClick={() => setMonth((m) => shiftMonth(m, 1))}>›</button>
      </div>

      <div className="stitch rise relative overflow-hidden rounded-2xl bg-gradient-to-br from-gold to-yellow p-5 text-on-gold shadow-[0_6px_24px_rgb(217_169_59/0.18)]">
        <Sparkle className="absolute right-6 top-5 h-4 w-4 text-on-gold/60" />
        <Sparkle className="absolute right-12 top-10 h-2.5 w-2.5 text-on-gold/45" delay="0.9s" />
        <Sparkle className="absolute right-4 top-14 h-2 w-2 text-on-gold/35" delay="1.7s" />
        <div className="text-xs font-semibold uppercase tracking-wide">Total del mes en {BASE_CURRENCY}</div>
        <div className="font-display text-3xl font-bold" data-testid="total-base">{formatMoney(summary.totalBase, BASE_CURRENCY)}</div>
        <div className="mt-1 text-xs font-medium">
          {summary.count} gasto{summary.count === 1 ? "" : "s"} · valuados con la cotización de cada compra
        </div>
      </div>

      {summary.count === 0 ? (
        <p className="py-6 text-center text-muted">No hay gastos en este mes.</p>
      ) : (
        <>
          <div className="rise rounded-xl border border-line bg-surface p-4" style={{ "--i": 1 } as React.CSSProperties}>
            <h3 className="mb-2 text-sm font-semibold text-muted">Por moneda</h3>
            <ul className="space-y-2">
              {summary.byCurrency.map((c) => (
                <li key={c.currency} className="flex items-baseline justify-between gap-2">
                  <span className="font-semibold">{formatMoney(c.amount, c.currency)}</span>
                  {c.currency !== BASE_CURRENCY && <span className="text-sm text-muted">≈ {formatMoney(c.base, BASE_CURRENCY)}</span>}
                </li>
              ))}
            </ul>
          </div>

          <div className="rise rounded-xl border border-line bg-surface p-4" style={{ "--i": 1 } as React.CSSProperties}>
            <h3 className="mb-2 text-sm font-semibold text-muted">Por categoría</h3>
            <ul className="space-y-3">
              {summary.byCategory.map((c) => (
                <li key={c.categoryId}>
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="truncate font-medium">{names.get(c.categoryId) ?? "Sin categoría"}</span>
                    <span>{formatMoney(c.base, BASE_CURRENCY)} <span className="text-xs text-muted">({Math.round((c.base / (summary.totalBase || 1)) * 100)}%)</span></span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-line">
                    <div className="bar-fill h-full bg-gold" style={{ width: `${maxCategory > 0 ? (c.base / maxCategory) * 100 : 0}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </>
      )}

      {budgets && budgets.length > 0 && (
        <div className="rise space-y-3 rounded-xl border border-line bg-surface p-4" style={{ "--i": 3 } as React.CSSProperties}>
          <h3 className="text-sm font-semibold text-muted">Presupuestos</h3>
          {budgets.map((p) => (
            <BudgetBar key={p.categoryId ?? "global"} label={p.categoryId === null ? "Total mensual" : (names.get(p.categoryId) ?? "Categoría")} progress={p} />
          ))}
        </div>
      )}
    </section>
  );
}
