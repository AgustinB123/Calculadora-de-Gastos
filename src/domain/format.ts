import { BASE_CURRENCY, currencyInfo, type CurrencyCode } from "./currency";

export function formatMoney(amount: number, currency: CurrencyCode): string {
  const { decimals } = currencyInfo(currency);
  const number = new Intl.NumberFormat("es-AR", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount);
  return `${number} ${currency}`;
}

/** Cotización: hasta 6 decimales sin ceros de relleno (0,22 / 1.670). */
export function formatRate(rate: number): string {
  return new Intl.NumberFormat("es-AR", { maximumFractionDigits: 6 }).format(rate);
}

export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "short", year: "numeric" }).format(new Date(iso));
}

/** Fecha y hora locales: `27 dic 2026 · 14:32`. */
export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "short", year: "numeric" }).format(d);
  const time = new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  return `${date} · ${time}`;
}

/** Línea de snapshot legible: `Tasa: 1.670 ARS/USD → 334.000,00 ARS`. */
export function formatSnapshotLine(currency: CurrencyCode, fxToBase: number, baseAmount: number): string {
  return `Tasa: ${formatRate(fxToBase)} ${BASE_CURRENCY}/${currency} → ${formatMoney(baseAmount, BASE_CURRENCY)}`;
}
