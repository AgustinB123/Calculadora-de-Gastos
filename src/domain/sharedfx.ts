import { BASE_CURRENCY, MAX_RATE, MIN_RATE, currencyInfo, roundToCurrency, type CurrencyCode } from "./currency";

/** Cotizaciones de referencia de un gasto compartido: ARS por 1 unidad de cada moneda (ARS es implícito = 1). */
export type SharedRates = Record<CurrencyCode, number>;

export const MAX_SHARED_RATES = 12;

/** Valor en ARS de 1 unidad de `currency` según las cotizaciones del gasto, o null si no hay dato. */
export function rateOf(currency: CurrencyCode, rates: SharedRates): number | null {
  if (currency === BASE_CURRENCY) return 1;
  const r = rates[currency];
  return typeof r === "number" && Number.isFinite(r) && r >= MIN_RATE && r <= MAX_RATE ? r : null;
}

export interface Equivalent {
  currency: CurrencyCode;
  amount: number;
}

/**
 * Lo que equivale `amount` (en `currency`) en las demás monedas con cotización en el gasto (ARS siempre que se pueda).
 * Usa SOLO el snapshot de cotizaciones del gasto: todos los participantes ven los mismos números.
 * Si no hay cotización de la moneda del gasto, no se puede convertir y devuelve [].
 */
export function equivalents(amount: number, currency: CurrencyCode, rates: SharedRates): Equivalent[] {
  const from = rateOf(currency, rates);
  if (from === null) return [];
  const targets = [BASE_CURRENCY, ...Object.keys(rates)].filter((c, i, all) => all.indexOf(c) === i && c !== currency);
  const out: Equivalent[] = [];
  for (const target of targets) {
    const to = rateOf(target, rates);
    if (to !== null) out.push({ currency: target, amount: roundToCurrency((amount * from) / to, target) });
  }
  return out;
}

const fmt = (n: number) => new Intl.NumberFormat("es-AR", { maximumFractionDigits: 6 }).format(n);

/** `1 USD = $1.250 ARS` (si no hay cotización: null). */
export function describeRate(currency: CurrencyCode, rates: SharedRates): string | null {
  if (currency === BASE_CURRENCY) return null;
  const r = rateOf(currency, rates);
  return r === null ? null : `1 ${currency} = $${fmt(r)} ${BASE_CURRENCY}`;
}

/** `Alias en Dólares (USD)`. */
export function paymentCurrencyLabel(code: CurrencyCode): string {
  const { name } = currencyInfo(code);
  return name === code ? `Alias en ${code}` : `Alias en ${name} (${code})`;
}
