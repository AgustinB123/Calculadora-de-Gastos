"use client";

import { useMemo, useState } from "react";
import {
  BASE_CURRENCY,
  categoryColor,
  colorForKey,
  currencyLabel,
  currentMonth,
  expensesInMonth,
  formatMoney,
  isSameMonth,
  monthLabel,
  shiftMonth,
  summarize,
} from "@/domain";
import { useAllCategories, useBudgetProgress, useCustomCurrencies, useExpenses } from "@/offline/hooks";
import { Sparkle } from "./art";
import { BudgetBar } from "./BudgetBar";
import { Donut } from "./charts";
import { ghostBtn } from "./ui";

export function Dashboard() {
  const [month, setMonth] = useState(currentMonth);
  const expenses = useExpenses();
  const categories = useAllCategories(); // incluye borradas: sus gastos históricos siguen en los gráficos
  const budgets = useBudgetProgress(month);
  useCustomCurrencies(); // nombres/banderas de monedas personalizadas
  const [by, setBy] = useState<"category" | "currency">("category");
  const [view, setView] = useState<"donut" | "bars">("donut");

  const monthExpenses = useMemo(() => expensesInMonth(expenses ?? [], month), [expenses, month]);
  const summary = useMemo(() => summarize(monthExpenses), [monthExpenses]);
  const names = useMemo(() => new Map((categories ?? []).map((c) => [c.id, c.name])), [categories]);
  const colors = useMemo(() => new Map((categories ?? []).map((c) => [c.id, categoryColor(c)])), [categories]);
  // Filas del gráfico: siempre en ARS según los snapshots de cada compra.
  const rows = useMemo(
    () =>
      by === "category"
        ? summary.byCategory.map((c) => ({ key: c.categoryId, label: names.get(c.categoryId) ?? "Sin categoría", value: c.base, color: colors.get(c.categoryId) ?? "#9db5cf", note: "" }))
        : summary.byCurrency.map((c) => ({ key: c.currency, label: currencyLabel(c.currency), value: c.base, color: colorForKey(c.currency), note: c.currency === BASE_CURRENCY ? "" : formatMoney(c.amount, c.currency) })),
    [by, summary, names, colors],
  );
  const isCurrent = isSameMonth(month, currentMonth());

  if (expenses === undefined) return <p className="p-4 text-muted">Cargando…</p>;
  const maxRow = rows.reduce((m, r) => Math.max(m, r.value), 0);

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
          <div className="rise space-y-3 rounded-xl border border-line bg-surface p-4" style={{ "--i": 1 } as React.CSSProperties}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1" role="group" aria-label="Agrupar por">
                {([["category", "Categoría"], ["currency", "Moneda"]] as const).map(([id, label]) => (
                  <button key={id} aria-pressed={by === id} className={`${ghostBtn} ${by === id ? "!border-gold !text-gold" : ""}`} onClick={() => setBy(id)}>{label}</button>
                ))}
              </div>
              <div className="flex gap-1" role="group" aria-label="Tipo de gráfico">
                {([["donut", "Torta"], ["bars", "Barras"]] as const).map(([id, label]) => (
                  <button key={id} aria-pressed={view === id} className={`${ghostBtn} ${view === id ? "!border-gold !text-gold" : ""}`} onClick={() => setView(id)}>{label}</button>
                ))}
              </div>
            </div>
            {view === "donut" && <Donut slices={rows} center={formatMoney(summary.totalBase, BASE_CURRENCY).replace(` ${BASE_CURRENCY}`, "")} caption={`${BASE_CURRENCY} · por ${by === "category" ? "categoría" : "moneda"}`} />}
            <ul className="space-y-3">
              {rows.map((r) => (
                <li key={r.key}>
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="flex min-w-0 items-center gap-2 font-medium">
                      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: r.color }} />
                      <span className="truncate">{r.label}</span>
                    </span>
                    <span className="shrink-0">
                      {formatMoney(r.value, BASE_CURRENCY)} <span className="text-xs text-muted">({Math.round((r.value / (summary.totalBase || 1)) * 100)}%)</span>
                    </span>
                  </div>
                  {r.note && <div className="pl-4 text-xs text-muted">{r.note}</div>}
                  {view === "bars" && (
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-line">
                      <div className="bar-fill h-full" style={{ width: `${maxRow > 0 ? (r.value / maxRow) * 100 : 0}%`, background: r.color }} />
                    </div>
                  )}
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
