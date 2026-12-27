import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useSyncExternalStore } from "react";
import { evaluateBudgets, type Quota, expensesInMonth, ratesFromList, type BudgetProgress, type FxRates, type Month } from "@/domain";
import { getLocalDb } from "./db";
import { getQuotaState, subscribeQuota } from "./quota";
import { getSession, subscribeSession, type SessionState } from "./session";
import { getSyncState, subscribeSyncState, type SyncUiState } from "./sync-worker";
import type { Budget, Category, Expense, Subcategory, SyncQueueItem } from "./types";

/** Todos devuelven `undefined` mientras cargan (y en el render del servidor). */

export function useExpenses(): Expense[] | undefined {
  return useLiveQuery(() =>
    getLocalDb().expenses.orderBy("spentAt").reverse().filter((e) => e.deletedAt === null).toArray(),
  );
}

export function useCategories(): Category[] | undefined {
  return useLiveQuery(async () => {
    const list = await getLocalDb().categories.filter((c) => c.deletedAt === null).toArray();
    return list.sort((a, b) => a.name.localeCompare(b.name, "es"));
  });
}

export function useSubcategories(categoryId: string | null): Subcategory[] | undefined {
  return useLiveQuery(async () => {
    if (categoryId === null) return [];
    const list = await getLocalDb().subcategories.where("categoryId").equals(categoryId).toArray();
    return list.filter((s) => s.deletedAt === null).sort((a, b) => a.name.localeCompare(b.name, "es"));
  }, [categoryId]);
}

export function useFxRates(): FxRates | undefined {
  return useLiveQuery(async () => ratesFromList(await getLocalDb().fx_rates.toArray()));
}

export function useQueueCounts(): { pending: number; error: number } | undefined {
  return useLiveQuery(async () => {
    const q = getLocalDb().sync_queue;
    const [pending, error] = await Promise.all([
      q.where("syncStatus").equals("pending").count(),
      q.where("syncStatus").equals("error").count(),
    ]);
    return { pending, error };
  });
}

export function useQueueErrors(): SyncQueueItem[] | undefined {
  return useLiveQuery(() => getLocalDb().sync_queue.where("syncStatus").equals("error").toArray());
}

export function useSyncState(): SyncUiState {
  return useSyncExternalStore(subscribeSyncState, getSyncState, getSyncState);
}

export function useSession(): SessionState {
  return useSyncExternalStore(subscribeSession, getSession, getSession);
}

export function useBudgets(): Budget[] | undefined {
  return useLiveQuery(() => getLocalDb().budgets.filter((b) => !b.deletedAt).toArray());
}

export function useAllSubcategories(): Subcategory[] | undefined {
  return useLiveQuery(() => getLocalDb().subcategories.filter((s) => s.deletedAt === null).toArray());
}

/** Avance de cada presupuesto en el mes indicado (gasto en ARS según snapshots congelados). */
export function useBudgetProgress(month: Month): BudgetProgress[] | undefined {
  const expenses = useExpenses();
  const budgets = useBudgets();
  const { year, month: m } = month;
  return useMemo(
    () => (expenses && budgets ? evaluateBudgets(budgets, expensesInMonth(expenses, { year, month: m })) : undefined),
    [expenses, budgets, year, m],
  );
}

export function useQuota(): Quota | null {
  return useSyncExternalStore(subscribeQuota, getQuotaState, getQuotaState);
}
