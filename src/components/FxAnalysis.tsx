"use client";

import { useMemo, useState } from "react";
import {
  BASE_CURRENCY,
  buildRateSeries,
  colorForKey,
  compareCurrencies,
  currencyLabel,
  formatRate,
  indexTo100,
  inPeriod,
  PERIODS,
  periodStart,
  type PeriodId,
  type SeriesStats,
} from "@/domain";
import { useCustomCurrencies, useExpenses, useFxRatesList } from "@/offline/hooks";
import { PointsChart, type LineSeries } from "./charts";
import { ghostBtn } from "./ui";

const pct = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : ""}${n.toFixed(1).replace(".", ",")}%`);
const tone = (n: number | null) => (n === null || n === 0 ? "text-muted" : n > 0 ? "text-bad" : "text-ok");

/**
 * Análisis de monedas. Usa SOLO datos propios: la cotización congelada en cada gasto (la que se usó ese día) y la
 * última cotización guardada. Sube = la moneda se encareció en ARS.
 */
export function FxAnalysis() {
  const expenses = useExpenses();
  const rates = useFxRatesList();
  useCustomCurrencies();
  const [period, setPeriod] = useState<PeriodId>("90d");
  const [selected, setSelected] = useState<string | "all">("all");

  const series = useMemo(() => buildRateSeries(expenses ?? [], rates ?? []), [expenses, rates]);
  const [now] = useState(() => Date.now()); // referencia fija mientras la pantalla está abierta
  const from = useMemo(() => periodStart(period, now), [period, now]);
  const comparison = useMemo(() => compareCurrencies(series, from), [series, from]);

  if (expenses === undefined || rates === undefined) return <p className="p-4 text-muted">Cargando…</p>;
  if (series.size === 0) {
    return <p className="rounded-xl border border-line bg-surface p-4 text-sm text-muted">Todavía no hay cotizaciones para analizar. Se arma sola con los gastos que cargues en monedas distintas de {BASE_CURRENCY}.</p>;
  }

  const codes = [...series.keys()];
  const shown = selected === "all" ? codes : [selected];
  const lines: LineSeries[] = shown.map((code) => {
    const points = inPeriod(series.get(code) ?? [], from);
    return { key: code, label: currencyLabel(code), color: colorForKey(code), points: selected === "all" ? indexTo100(points) : points };
  });

  const row = (s: SeriesStats) => (
    <tr key={s.currency} className="border-t border-line/60">
      <td className="py-2 pr-2"><span aria-hidden="true" className="mr-1.5 inline-block h-2.5 w-2.5 rounded-full" style={{ background: colorForKey(s.currency) }} />{currencyLabel(s.currency)}</td>
      <td className="py-2 text-right">{formatRate(s.last)}</td>
      <td className={`py-2 text-right font-semibold ${tone(s.changePct)}`}>{pct(s.changePct)}</td>
      <td className="py-2 text-right">{s.volatilityPct === null ? "—" : `${s.volatilityPct.toFixed(1).replace(".", ",")}%`}</td>
      <td className="py-2 text-right text-muted">{s.points}</td>
    </tr>
  );

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Período">
        {PERIODS.map((p) => (
          <button key={p.id} aria-pressed={period === p.id} className={`${ghostBtn} ${period === p.id ? "!border-gold !text-gold" : ""}`} onClick={() => setPeriod(p.id)}>{p.label}</button>
        ))}
      </div>

      <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Moneda">
          <button aria-pressed={selected === "all"} className={`${ghostBtn} ${selected === "all" ? "!border-gold !text-gold" : ""}`} onClick={() => setSelected("all")}>Comparar todas</button>
          {codes.map((c) => (
            <button key={c} aria-pressed={selected === c} className={`${ghostBtn} ${selected === c ? "!border-gold !text-gold" : ""}`} onClick={() => setSelected(c)}>{currencyLabel(c)}</button>
          ))}
        </div>
        <PointsChart
          series={lines}
          yLabel={selected === "all" ? "las monedas (base 100)" : `${selected} en ${BASE_CURRENCY}`}
          format={(n) => (selected === "all" ? n.toFixed(0) : formatRate(Math.round(n * 100) / 100))}
        />
        <p className="text-xs text-muted">
          {selected === "all" ? "Cada moneda arranca en 100 al inicio del período, para compararlas aunque valgan muy distinto." : `Pesos (${BASE_CURRENCY}) por 1 ${selected}.`} Cada punto es una cotización que usaste o guardaste.
        </p>
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
          {lines.map((l) => (
            <li key={l.key} className="flex items-center gap-1"><span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ background: l.color }} />{l.label}</li>
          ))}
        </ul>
      </div>

      {comparison.stats.length > 0 && (
        <div className="space-y-3 rounded-xl border border-line bg-surface p-4">
          <h3 className="text-sm font-semibold text-muted">Comparativa del período</h3>
          <div className="grid gap-2 text-sm">
            {comparison.biggestRise && comparison.biggestRise.changePct! > 0 && <p>📈 <strong>{currencyLabel(comparison.biggestRise.currency)}</strong> fue la que más subió ({pct(comparison.biggestRise.changePct)}): rindió más para quien la tenía.</p>}
            {comparison.cheapest && comparison.cheapest.currency !== comparison.biggestRise?.currency && <p>🛒 <strong>{currencyLabel(comparison.cheapest.currency)}</strong> se consiguió mejor ({pct(comparison.cheapest.changePct)}): fue la que menos se encareció.</p>}
            {comparison.mostStable && <p>⚖️ <strong>{currencyLabel(comparison.mostStable.currency)}</strong> fue la más estable (volatilidad {comparison.mostStable.volatilityPct!.toFixed(1).replace(".", ",")}%).</p>}
            {!comparison.biggestRise && <p className="text-muted">Hacen falta al menos 2 cotizaciones en el período para comparar.</p>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted">
                <tr><th className="pb-1 text-left font-medium">Moneda</th><th className="pb-1 text-right font-medium">Última</th><th className="pb-1 text-right font-medium">Variación</th><th className="pb-1 text-right font-medium">Volat.</th><th className="pb-1 text-right font-medium">Puntos</th></tr>
              </thead>
              <tbody>{comparison.stats.map(row)}</tbody>
            </table>
          </div>
          <p className="text-xs text-muted">Variación: cambio entre la primera y la última cotización del período (rojo = se encareció, verde = bajó). Volatilidad: cuánto se mueve respecto de su promedio; menor = más estable.</p>
        </div>
      )}
    </section>
  );
}
