import type { Quota } from "@/domain";

/** Último cupo informado por el servidor (la fuente de verdad); `null` = todavía no se sabe / sin sesión. */
let current: Quota | null = null;
const listeners = new Set<() => void>();

export const getQuotaState = () => current;
export function setQuotaState(next: Quota | null): void {
  if (current?.used === next?.used && current?.limit === next?.limit) return;
  current = next;
  listeners.forEach((l) => l());
}
export function subscribeQuota(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
