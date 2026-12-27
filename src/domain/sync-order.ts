import type { IsoTimestamp, SyncEntity } from "./types";

/**
 * Jerarquía de entidades para la sync: un padre debe existir en el servidor antes que sus hijos
 * (FK estrictas: categoría -> subcategoría -> gasto).
 */
export const SYNC_ENTITY_RANK: Record<SyncEntity, number> = {
  category: 0,
  subcategory: 1,
  budget: 2,
  fx_rate: 3,
  expense: 4,
};

/** Orden de envío: cronológico (causal) y, ante empate, padres antes que hijos. */
export function compareSyncOps(
  a: { entity: SyncEntity; createdAt: IsoTimestamp },
  b: { entity: SyncEntity; createdAt: IsoTimestamp },
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return SYNC_ENTITY_RANK[a.entity] - SYNC_ENTITY_RANK[b.entity];
}
