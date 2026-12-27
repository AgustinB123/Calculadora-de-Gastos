/** Moneda base: pivote de todas las conversiones (A -> ARS -> B). */
export const BASE_CURRENCY = "ARS" as const;

export const CURRENCIES = {
  ARS: { name: "Peso argentino", flag: "🇦🇷", decimals: 2 },
  USD: { name: "Dólar estadounidense", flag: "🇺🇸", decimals: 2 },
  BRL: { name: "Real brasileño", flag: "🇧🇷", decimals: 2 },
  PYG: { name: "Guaraní paraguayo", flag: "🇵🇾", decimals: 0 },
  EUR: { name: "Euro", flag: "🇪🇺", decimals: 2 },
} as const;

export type CurrencyCode = keyof typeof CURRENCIES;

export const CURRENCY_CODES = Object.keys(CURRENCIES) as CurrencyCode[];

export function isCurrencyCode(value: string): value is CurrencyCode {
  return Object.hasOwn(CURRENCIES, value);
}

/** Bandera + código, p. ej. `🇧🇷 BRL`. */
export function currencyLabel(code: CurrencyCode): string {
  return `${CURRENCIES[code].flag} ${code}`;
}

/** Redondea un monto a los decimales propios de la moneda (PYG: 0). */
export function roundToCurrency(amount: number, currency: CurrencyCode): number {
  const factor = 10 ** CURRENCIES[currency].decimals;
  return Math.round((amount + Number.EPSILON) * factor) / factor;
}

/**
 * Límites de validación: coinciden con las columnas `numeric` de Postgres y con el protocolo de sync.
 * Validarlos en el cliente evita que un valor pase el formulario y el servidor lo rechace después.
 */
export const MAX_AMOUNT = 1e12;
export const MAX_BASE_AMOUNT = 1e14;
/** Cotización: numeric(20,8) -> mínimo representable 1e-8; máximo razonable 1e11. */
export const MIN_RATE = 1e-8;
export const MAX_RATE = 1e11;
