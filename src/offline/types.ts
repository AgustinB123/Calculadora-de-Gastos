import type { CurrencyCode, CustomCurrency } from "@/domain/currency";
import type { FxRate, IsoTimestamp, SyncEntity, SyncOperation, SyncStatus } from "@/domain/types";

export type { FxRate, CustomCurrency };

/** IDs generados en el cliente (UUID) para permitir crear offline sin colisiones. */
export type EntityId = string;

interface Syncable {
  id: EntityId;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
  /** Borrado lógico: evita resurrección de registros eliminados offline. */
  deletedAt: IsoTimestamp | null;
}

export interface Category extends Syncable {
  name: string;
  /** `#rrggbb` pastel asignado al crearla. Ausente en categorías anteriores (se deriva del id). */
  color?: string | null;
}

export interface Subcategory extends Syncable {
  categoryId: EntityId;
  name: string;
}

export interface Expense extends Syncable {
  description: string;
  categoryId: EntityId;
  subcategoryId: EntityId | null;
  currency: CurrencyCode;
  amount: number;
  /** Snapshot inmutable de la cotización usada al registrar el gasto. */
  fxToBaseSnapshot: number;
  baseAmountSnapshot: number;
  /** Fecha del gasto (ISO-8601). */
  spentAt: IsoTimestamp;
}

/**
 * Presupuesto mensual recurrente en moneda base (ARS). `id` = `"global"` o el id de la categoría.
 * Se sincroniza como `budget` (LWW por `updatedAt`). Quitar un presupuesto deja un tombstone (`deletedAt`)
 * para que el borrado también llegue al servidor; las filas anteriores a este campo se tratan como vivas.
 */
export interface Budget {
  id: string;
  categoryId: EntityId | null;
  monthlyLimit: number;
  updatedAt: IsoTimestamp;
  deletedAt?: IsoTimestamp | null;
}

export interface SyncQueueItem {
  /** Clave idempotente de la operación. */
  opId: string;
  entity: SyncEntity;
  entityId: EntityId;
  operation: SyncOperation;
  payload: unknown;
  syncStatus: SyncStatus;
  retryCount: number;
  /** Backoff: no reintentar antes de esta fecha. */
  nextAttemptAt?: IsoTimestamp | null;
  createdAt: IsoTimestamp;
  lastError: string | null;
}
