import { BASE_CURRENCY, type CurrencyCode } from "./currency";

/** Un valor observado de una moneda en ARS: la cotización congelada en un gasto, o la última cotización guardada. */
export interface RatePoint {
  /** ms desde epoch. */
  t: number;
  /** ARS por 1 unidad de la moneda. */
  rate: number;
}

export interface AnalysisExpense {
  currency: CurrencyCode;
  spentAt: string;
  fxToBaseSnapshot: number;
  deletedAt: string | null;
}
export interface AnalysisRate {
  currency: CurrencyCode;
  rateToBase: number;
  updatedAt: string;
}

/**
 * Series de cotización por moneda a partir de los snapshots de los gastos (la cotización que realmente se usó cada día)
 * más la última cotización guardada en `fx_rates`. Nunca consulta valores externos: todo sale de datos propios.
 */
export function buildRateSeries(expenses: readonly AnalysisExpense[], rates: readonly AnalysisRate[]): Map<CurrencyCode, RatePoint[]> {
  const map = new Map<CurrencyCode, RatePoint[]>();
  const add = (currency: CurrencyCode, iso: string, rate: number) => {
    const t = Date.parse(iso);
    if (currency === BASE_CURRENCY || !Number.isFinite(t) || !(rate > 0)) return;
    const list = map.get(currency) ?? [];
    list.push({ t, rate });
    map.set(currency, list);
  };
  for (const e of expenses) if (e.deletedAt === null) add(e.currency, e.spentAt, e.fxToBaseSnapshot);
  for (const r of rates) add(r.currency, r.updatedAt, r.rateToBase);
  for (const [currency, list] of map) {
    list.sort((a, b) => a.t - b.t || a.rate - b.rate);
    map.set(currency, list.filter((p, i) => i === 0 || p.t !== list[i - 1]!.t || p.rate !== list[i - 1]!.rate));
  }
  return map;
}

export const PERIODS = [
  { id: "30d", label: "30 días", days: 30 },
  { id: "90d", label: "90 días", days: 90 },
  { id: "180d", label: "6 meses", days: 180 },
  { id: "365d", label: "1 año", days: 365 },
  { id: "all", label: "Todo", days: null },
] as const;
export type PeriodId = (typeof PERIODS)[number]["id"];

export function periodStart(id: PeriodId, now: number): number | null {
  const days = PERIODS.find((p) => p.id === id)?.days ?? null;
  return days === null ? null : now - days * 86_400_000;
}

export const inPeriod = (points: readonly RatePoint[], from: number | null): RatePoint[] => (from === null ? [...points] : points.filter((p) => p.t >= from));

export interface SeriesStats {
  currency: CurrencyCode;
  points: number;
  first: number;
  last: number;
  /** Variación % entre el primer y el último valor del período (null con menos de 2 puntos). */
  changePct: number | null;
  min: number;
  max: number;
  mean: number;
  /** Volatilidad: desvío estándar / promedio, en %. Menor = más estable (null con menos de 2 puntos). */
  volatilityPct: number | null;
}

export function seriesStats(currency: CurrencyCode, points: readonly RatePoint[]): SeriesStats | null {
  if (points.length === 0) return null;
  const rates = points.map((p) => p.rate);
  const first = rates[0]!;
  const last = rates[rates.length - 1]!;
  const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
  const enough = points.length >= 2;
  const variance = rates.reduce((a, r) => a + (r - mean) ** 2, 0) / rates.length;
  return {
    currency,
    points: points.length,
    first,
    last,
    changePct: enough ? ((last - first) / first) * 100 : null,
    min: Math.min(...rates),
    max: Math.max(...rates),
    mean,
    volatilityPct: enough ? (Math.sqrt(variance) / mean) * 100 : null,
  };
}

export interface Comparison {
  stats: SeriesStats[];
  /** Mayor suba en ARS en el período (rindió más para quien la tenía). */
  biggestRise: SeriesStats | null;
  /** Menor suba o mayor baja (salió más barata para quien la compró). */
  cheapest: SeriesStats | null;
  /** Menor volatilidad. */
  mostStable: SeriesStats | null;
}

/** Compara todas las monedas con al menos 2 puntos en el período. Las de 1 solo punto se listan pero no compiten. */
export function compareCurrencies(series: ReadonlyMap<CurrencyCode, readonly RatePoint[]>, from: number | null): Comparison {
  const stats = [...series]
    .map(([currency, points]) => seriesStats(currency, inPeriod(points, from)))
    .filter((s): s is SeriesStats => s !== null)
    .sort((a, b) => (b.changePct ?? -Infinity) - (a.changePct ?? -Infinity));
  const comparable = stats.filter((s) => s.changePct !== null && s.volatilityPct !== null);
  const by = (pick: (s: SeriesStats) => number, dir: 1 | -1) => comparable.reduce<SeriesStats | null>((best, s) => (best === null || (pick(s) - pick(best)) * dir > 0 ? s : best), null);
  return {
    stats,
    biggestRise: by((s) => s.changePct!, 1),
    cheapest: by((s) => s.changePct!, -1),
    mostStable: by((s) => s.volatilityPct!, -1),
  };
}

/** Serie en base 100 (primer valor = 100): permite superponer monedas de escalas muy distintas. */
export function indexTo100(points: readonly RatePoint[]): RatePoint[] {
  const first = points[0]?.rate;
  return first ? points.map((p) => ({ t: p.t, rate: (p.rate / first) * 100 })) : [];
}
