"use client";

import { useMemo, useState } from "react";
import {
  BASE_CURRENCY,
  categoryColor,
  withAlpha,
  currencyLabel,
  type CurrencyCode,
  expensesToCsv,
  filterExpenses,
  formatDateTime,
  formatMoney,
  formatSnapshotLine,
  summarize,
  type ExpenseFilters,
} from "@/domain";
import { getLocalDb } from "@/offline/db";
import { useAllCategories, useAllSubcategories, useCategories, useCustomCurrencies, useExpenses, useSubcategories } from "@/offline/hooks";
import { deleteExpense } from "@/offline/repo";
import type { Expense } from "@/offline/types";
import { CSV_BOM, downloadText, todayStamp } from "./download";
import { ExpenseForm } from "./ExpenseForm";
import { ghostBtn, inputClass, labelClass } from "./ui";

const EMPTY = { search: "", currency: "", categoryId: "", subcategoryId: "", from: "", to: "" } as const;
type FormFilters = { [K in keyof typeof EMPTY]: string };

export function History() {
  const expenses = useExpenses();
  const categories = useCategories();
  const everyCategory = useAllCategories(); // con las borradas: los gastos viejos conservan su etiqueta
  const allSubs = useAllSubcategories();
  useCustomCurrencies(); // re-renderiza al cambiar nombres/banderas de monedas
  const usedCurrencies = useMemo(() => [...new Set((expenses ?? []).map((e) => e.currency))].sort(), [expenses]);
  const [f, setF] = useState<FormFilters>({ ...EMPTY });
  const [editing, setEditing] = useState<Expense | null>(null);
  const subOptions = useSubcategories(f.categoryId || null);

  const colors = useMemo(() => new Map((everyCategory ?? []).map((c) => [c.id, categoryColor(c)])), [everyCategory]);
  const names = useMemo(
    () => ({
      category: new Map((everyCategory ?? []).map((c) => [c.id, c.name])),
      subcategory: new Map((allSubs ?? []).map((s) => [s.id, s.name])),
    }),
    [everyCategory, allSubs],
  );

  const filters: ExpenseFilters = useMemo(
    () => ({
      search: f.search || undefined,
      currency: (f.currency || undefined) as CurrencyCode | undefined,
      categoryId: f.categoryId || undefined,
      subcategoryId: f.subcategoryId || undefined,
      from: f.from || undefined,
      to: f.to || undefined,
    }),
    [f],
  );
  const filtered = useMemo(() => filterExpenses(expenses ?? [], filters, names), [expenses, filters, names]);
  const summary = useMemo(() => summarize(filtered), [filtered]);
  const active = Object.values(f).some(Boolean);
  const set = <K extends keyof FormFilters>(key: K, value: string) => setF((prev) => ({ ...prev, [key]: value }));

  if (expenses === undefined) return <p className="p-4 text-muted">Cargando…</p>;

  const rangeInvalid = f.from !== "" && f.to !== "" && f.from > f.to;

  return (
    <section className="space-y-3">
      <input className={inputClass} type="search" placeholder="Buscar en descripción, categoría o detalle…" aria-label="Buscar" value={f.search} onChange={(e) => set("search", e.target.value)} />

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className={labelClass} htmlFor="f-from">Desde</label>
          <input id="f-from" type="date" className={inputClass} value={f.from} onChange={(e) => set("from", e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="f-to">Hasta</label>
          <input id="f-to" type="date" className={inputClass} value={f.to} onChange={(e) => set("to", e.target.value)} />
        </div>
      </div>
      {rangeInvalid && <p role="alert" className="text-sm text-yellow">“Desde” es posterior a “Hasta”: no habrá resultados.</p>}

      <div className="grid grid-cols-2 gap-2">
        <select className={inputClass} aria-label="Moneda" value={f.currency} onChange={(e) => set("currency", e.target.value)}>
          <option value="">Todas las monedas</option>
          {usedCurrencies.map((c) => (
            <option key={c} value={c}>{currencyLabel(c)}</option>
          ))}
        </select>
        <select className={inputClass} aria-label="Categoría" value={f.categoryId} onChange={(e) => setF((p) => ({ ...p, categoryId: e.target.value, subcategoryId: "" }))}>
          <option value="">Todas las categorías</option>
          {(categories ?? []).map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>
      {f.categoryId !== "" && (subOptions?.length ?? 0) > 0 && (
        <select className={inputClass} aria-label="Detalle" value={f.subcategoryId} onChange={(e) => set("subcategoryId", e.target.value)}>
          <option value="">Todos los detalles</option>
          {(subOptions ?? []).map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
      )}

      <div className="flex gap-2">
        {active && <button className={ghostBtn} onClick={() => setF({ ...EMPTY })}>Limpiar filtros</button>}
        <button
          className={ghostBtn}
          disabled={filtered.length === 0}
          onClick={() => downloadText(`gastos-filtrados-${todayStamp()}.csv`, "text/csv", CSV_BOM + expensesToCsv(filtered, names))}
        >
          Exportar CSV ({filtered.length})
        </button>
      </div>

      <div className="rounded-xl bg-gold/10 p-3 text-sm text-ink">
        <div className="text-xs uppercase tracking-wide text-gold">
          {filtered.length} gasto{filtered.length === 1 ? "" : "s"} · valores al momento de cada compra
        </div>
        <div className="text-xl font-semibold" data-testid="history-total">{formatMoney(summary.totalBase, BASE_CURRENCY)}</div>
        {summary.byCurrency.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-x-3 text-xs">
            {summary.byCurrency.map((c) => (
              <span key={c.currency}>{formatMoney(c.amount, c.currency)}</span>
            ))}
          </div>
        )}
      </div>

      {filtered.length === 0 ? (
        <p className="py-8 text-center text-muted">{expenses.length === 0 ? "Todavía no cargaste gastos." : "Ningún gasto coincide con los filtros."}</p>
      ) : (
        <ul className="space-y-2">
          {filtered.map((e, index) => (
            <li
              key={e.id}
              className="rise rounded-xl border border-line border-l-4 bg-surface p-3"
              style={{
                "--i": Math.min(index, 8),
                borderLeftColor: colors.get(e.categoryId) ?? "transparent",
                backgroundImage: `linear-gradient(90deg, ${withAlpha(colors.get(e.categoryId) ?? "#000000", 0.1)}, transparent 55%)`,
              } as React.CSSProperties}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-medium">{e.description}</div>
                  <div className="text-xs text-muted">
                    {formatDateTime(e.spentAt)} · <span style={{ color: colors.get(e.categoryId) }}>{names.category.get(e.categoryId) ?? "—"}</span>
                    {e.subcategoryId && ` › ${names.subcategory.get(e.subcategoryId) ?? ""}`}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-semibold">{formatMoney(e.amount, e.currency)}</div>
                  {e.currency !== BASE_CURRENCY && (
                    <div className="text-xs text-muted">{formatSnapshotLine(e.currency, e.fxToBaseSnapshot, e.baseAmountSnapshot)}</div>
                  )}
                </div>
              </div>
              <div className="mt-2 flex gap-2">
                <button className={ghostBtn} onClick={() => setEditing(e)}>Editar</button>
                <button
                  className={`${ghostBtn} text-bad`}
                  onClick={() => {
                    if (window.confirm(`¿Eliminar "${e.description}"?`)) void deleteExpense(getLocalDb(), e.id);
                  }}
                >
                  Eliminar
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {editing && (
        <div className="fixed inset-0 z-20 flex items-end bg-black/40 sm:items-center sm:justify-center" role="dialog" aria-modal="true">
          <div className="max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl bg-bg p-4 sm:max-w-md sm:rounded-2xl">
            <h2 className="mb-3 text-lg font-semibold">Editar gasto</h2>
            <ExpenseForm expense={editing} onDone={() => setEditing(null)} />
          </div>
        </div>
      )}
    </section>
  );
}
