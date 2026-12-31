/** Moneda base: pivote de todas las conversiones (A -> ARS -> B). */
export const BASE_CURRENCY = "ARS" as const;

export const CURRENCIES = {
  ARS: { name: "Peso argentino", flag: "🇦🇷", decimals: 2 },
  USD: { name: "Dólar estadounidense", flag: "🇺🇸", decimals: 2 },
  BRL: { name: "Real brasileño", flag: "🇧🇷", decimals: 2 },
  PYG: { name: "Guaraní paraguayo", flag: "🇵🇾", decimals: 0 },
  EUR: { name: "Euro", flag: "🇪🇺", decimals: 2 },
} as const;

export type BuiltinCurrency = keyof typeof CURRENCIES;
/** Código de moneda: una de las integradas o una personalizada del usuario (`CURRENCY_CODE_RE`). */
export type CurrencyCode = string;

/** Formato de cualquier código (integrado o personalizado). La base de datos aplica el mismo patrón. */
export const CURRENCY_CODE_RE = /^[A-Z][A-Z0-9]{2,9}$/;

/** Las integradas (siempre disponibles). Las personalizadas se suman con `registerCustomCurrencies`. */
export const CURRENCY_CODES: CurrencyCode[] = Object.keys(CURRENCIES);

export function isCurrencyCode(value: string): value is BuiltinCurrency {
  return Object.hasOwn(CURRENCIES, value);
}

export interface CurrencyInfo {
  name: string;
  flag: string;
  decimals: number;
  symbol: string;
  custom: boolean;
  /** Archivada: se conserva para mostrar gastos históricos, pero no se ofrece para gastos nuevos. */
  archived: boolean;
}

/** Definición de una moneda personalizada (misma forma que la fila local y el payload de sync). */
export interface CustomCurrency {
  code: CurrencyCode;
  name: string;
  symbol: string;
  flag: string;
  decimals: number;
  createdAt: string;
  updatedAt: string;
  /** Si no es null, la moneda está archivada. */
  deletedAt: string | null;
}

let customRegistry = new Map<string, CustomCurrency>();

/** Reemplaza el registro de monedas personalizadas (lo llama la capa de datos al cargar/cambiar). */
export function registerCustomCurrencies(list: readonly CustomCurrency[]): void {
  customRegistry = new Map(list.map((c) => [c.code, c]));
}

/** Datos de una moneda. Un código desconocido (p. ej. de otro usuario) se muestra tal cual, con 2 decimales. */
export function currencyInfo(code: CurrencyCode): CurrencyInfo {
  if (isCurrencyCode(code)) return { ...CURRENCIES[code], symbol: code, custom: false, archived: false };
  const c = customRegistry.get(code);
  if (c) return { name: c.name, flag: c.flag, decimals: c.decimals, symbol: c.symbol, custom: true, archived: c.deletedAt !== null };
  return { name: code, flag: "💱", decimals: 2, symbol: code, custom: true, archived: false };
}

/** Códigos disponibles para cargar gastos nuevos: integradas + personalizadas activas. */
export function activeCurrencyCodes(): CurrencyCode[] {
  return [...CURRENCY_CODES, ...[...customRegistry.values()].filter((c) => c.deletedAt === null).map((c) => c.code)];
}

/** Bandera + código, p. ej. `🇧🇷 BRL`. */
export function currencyLabel(code: CurrencyCode): string {
  return `${currencyInfo(code).flag} ${code}`;
}

/** Redondea un monto a los decimales propios de la moneda (PYG: 0). */
export function roundToCurrency(amount: number, currency: CurrencyCode): number {
  const factor = 10 ** currencyInfo(currency).decimals;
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
