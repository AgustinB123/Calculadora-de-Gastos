import { BASE_CURRENCY, activeCurrencyCodes, MAX_RATE, MIN_RATE, roundToCurrency, type CurrencyCode } from "./currency";
import type { FxOverrides, FxRate, FxRates, IsoTimestamp } from "./types";

export type RateSource = "base" | "override" | "memory";

export interface ResolvedRate {
  rateToBase: number;
  source: RateSource;
}

export class MissingRateError extends Error {
  constructor(readonly currency: CurrencyCode) {
    super(`No hay cotización guardada para ${currency}`);
    this.name = "MissingRateError";
  }
}

function assertValidRate(rate: number): void {
  if (!Number.isFinite(rate) || rate < MIN_RATE || rate > MAX_RATE) throw new RangeError(`Cotización inválida: ${rate}`);
}

/** Arma la memoria a partir de las filas guardadas (p. ej. Dexie `fx_rates`). */
export function ratesFromList(list: readonly FxRate[]): FxRates {
  const out: FxRates = {};
  for (const rate of list) out[rate.currency] = rate;
  return out;
}

/** Última cotización recordada para `currency`, o `null` si nunca se usó (la base siempre vale 1). */
export function getLastRate(rates: FxRates, currency: CurrencyCode): number | null {
  if (currency === BASE_CURRENCY) return 1;
  return rates[currency]?.rateToBase ?? null;
}

/**
 * Cotización efectiva: la editada al vuelo si existe, si no la memoria.
 * Es lo que autocompleta el formulario al elegir una moneda (`null` = el usuario debe cargarla).
 */
export function resolveRate(rates: FxRates, currency: CurrencyCode, override?: number): ResolvedRate | null {
  if (currency === BASE_CURRENCY) return { rateToBase: 1, source: "base" };
  if (override !== undefined) {
    assertValidRate(override);
    return { rateToBase: override, source: "override" };
  }
  const last = getLastRate(rates, currency);
  return last === null ? null : { rateToBase: last, source: "memory" };
}

/**
 * Devuelve una memoria nueva con la cotización guardada (no muta la original).
 * Usar solo cuando el usuario confirma/guarda; las consultas del conversor no deben llamarla.
 */
export function rememberRate(rates: FxRates, currency: CurrencyCode, rateToBase: number, now: IsoTimestamp): FxRates {
  if (currency === BASE_CURRENCY) return rates;
  assertValidRate(rateToBase);
  return { ...rates, [currency]: { currency, rateToBase, updatedAt: now } };
}

export interface Conversion {
  from: CurrencyCode;
  to: CurrencyCode;
  amount: number;
  result: number;
  /** Cuántas unidades de `to` vale 1 unidad de `from`. */
  rate: number;
}

function rateOrThrow(rates: FxRates, currency: CurrencyCode, overrides: FxOverrides): number {
  const resolved = resolveRate(rates, currency, overrides[currency]);
  if (!resolved) throw new MissingRateError(currency);
  return resolved.rateToBase;
}

/**
 * Conversión cruzada vía la moneda base: from -> ARS -> to.
 * `overrides` permite usar tasas temporales sin tocar la memoria (modo solo consulta).
 */
export function convert(
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode,
  rates: FxRates,
  overrides: FxOverrides = {},
): Conversion {
  if (!Number.isFinite(amount)) throw new RangeError("amount inválido");
  const rate = rateOrThrow(rates, from, overrides) / rateOrThrow(rates, to, overrides);
  return { from, to, amount, result: roundToCurrency(amount * rate, to), rate };
}

/** Equivalencia en todas las monedas conocidas; omite las que no tienen cotización guardada. */
export function convertToAll(
  amount: number,
  from: CurrencyCode,
  rates: FxRates,
  overrides: FxOverrides = {},
): Partial<Record<CurrencyCode, number>> {
  const out: Partial<Record<CurrencyCode, number>> = {};
  for (const to of activeCurrencyCodes()) {
    try {
      out[to] = convert(amount, from, to, rates, overrides).result;
    } catch (error) {
      if (!(error instanceof MissingRateError)) throw error;
    }
  }
  return out;
}
