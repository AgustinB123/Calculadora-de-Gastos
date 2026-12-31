import type { CurrencyCode } from "./currency";

/** Valores permitidos compartidos entre Dexie, Drizzle (CHECK constraints) y la API. */
export const SYNC_STATUSES = ["pending", "synced", "error"] as const;
export const SYNC_OPERATIONS = ["create", "update", "delete"] as const;
export const SYNC_ENTITIES = ["expense", "category", "subcategory", "budget", "fx_rate", "currency"] as const;

export type SyncStatus = (typeof SYNC_STATUSES)[number];
export type SyncOperation = (typeof SYNC_OPERATIONS)[number];
export type SyncEntity = (typeof SYNC_ENTITIES)[number];

/** ISO-8601 UTC. Se usa para Last-Write-Wins. */
export type IsoTimestamp = string;

/**
 * Última cotización conocida de una moneda.
 * `rateToBase`: cuántas unidades de la moneda base (ARS) vale 1 unidad de `currency`.
 * Ej.: 1 USD = 1670 ARS -> rateToBase = 1670; 1 PYG = 0.22 ARS -> rateToBase = 0.22.
 */
export interface FxRate {
  currency: CurrencyCode;
  rateToBase: number;
  updatedAt: IsoTimestamp;
}

/** Memoria de cotizaciones por moneda (la base no se guarda: siempre vale 1). */
export type FxRates = Partial<Record<CurrencyCode, FxRate>>;

/** Tasas temporales para una consulta; nunca modifican la memoria. */
export type FxOverrides = Partial<Record<CurrencyCode, number>>;

/** Parte del gasto que se congela al registrarlo. */
export interface FxSnapshot {
  currency: CurrencyCode;
  fxToBaseSnapshot: number;
  baseAmountSnapshot: number;
}
