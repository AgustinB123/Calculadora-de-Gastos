import { BASE_CURRENCY, roundToCurrency, type CurrencyCode } from "./currency";
import { localDay, monthDayRange, type Month } from "./period";

/** Forma mínima de un gasto para reportes (el `Expense` de Dexie la cumple). */
export interface ReportExpense {
  spentAt: string;
  currency: CurrencyCode;
  amount: number;
  /** Valor en ARS congelado al registrar el gasto. Los reportes NUNCA usan cotizaciones actuales. */
  baseAmountSnapshot: number;
  categoryId: string;
  subcategoryId: string | null;
  description: string;
}

// ---------- Resumen ----------

export interface CurrencyTotal {
  currency: CurrencyCode;
  amount: number;
  base: number;
  count: number;
}
export interface CategoryTotal {
  categoryId: string;
  base: number;
  count: number;
}
export interface Summary {
  count: number;
  totalBase: number;
  byCurrency: CurrencyTotal[];
  byCategory: CategoryTotal[];
}

/** Suma usando únicamente los snapshots guardados: cambiar la cotización de hoy no altera el pasado. */
export function summarize(expenses: readonly ReportExpense[]): Summary {
  const byCurrency = new Map<CurrencyCode, CurrencyTotal>();
  const byCategory = new Map<string, CategoryTotal>();
  let totalBase = 0;

  for (const e of expenses) {
    totalBase += e.baseAmountSnapshot;
    const c = byCurrency.get(e.currency) ?? { currency: e.currency, amount: 0, base: 0, count: 0 };
    c.amount += e.amount;
    c.base += e.baseAmountSnapshot;
    c.count += 1;
    byCurrency.set(e.currency, c);
    const k = byCategory.get(e.categoryId) ?? { categoryId: e.categoryId, base: 0, count: 0 };
    k.base += e.baseAmountSnapshot;
    k.count += 1;
    byCategory.set(e.categoryId, k);
  }

  const fixBase = <T extends { base: number }>(row: T): T => ({ ...row, base: roundToCurrency(row.base, BASE_CURRENCY) });
  return {
    count: expenses.length,
    totalBase: roundToCurrency(totalBase, BASE_CURRENCY),
    byCurrency: [...byCurrency.values()]
      .map((c) => ({ ...fixBase(c), amount: roundToCurrency(c.amount, c.currency) }))
      .sort((a, b) => b.base - a.base),
    byCategory: [...byCategory.values()].map(fixBase).sort((a, b) => b.base - a.base),
  };
}

// ---------- Filtros ----------

export interface ExpenseFilters {
  /** `YYYY-MM-DD` local, inclusivo. */
  from?: string;
  to?: string;
  currency?: CurrencyCode;
  categoryId?: string;
  subcategoryId?: string;
  search?: string;
}

export interface NameLookup {
  category?: ReadonlyMap<string, string>;
  subcategory?: ReadonlyMap<string, string>;
}

const fold = (text: string) => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** La búsqueda ignora mayúsculas y tildes, y mira descripción, categoría y detalle. */
export function filterExpenses<T extends ReportExpense>(expenses: readonly T[], f: ExpenseFilters, names: NameLookup = {}): T[] {
  const q = f.search ? fold(f.search.trim()) : "";
  return expenses.filter((e) => {
    if (f.currency && e.currency !== f.currency) return false;
    if (f.categoryId && e.categoryId !== f.categoryId) return false;
    if (f.subcategoryId && e.subcategoryId !== f.subcategoryId) return false;
    if (f.from || f.to) {
      const day = localDay(e.spentAt);
      if (f.from && day < f.from) return false;
      if (f.to && day > f.to) return false;
    }
    if (q) {
      const haystack = fold(
        [e.description, names.category?.get(e.categoryId), e.subcategoryId ? names.subcategory?.get(e.subcategoryId) : undefined]
          .filter(Boolean)
          .join(" "),
      );
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}

export const expensesInMonth = <T extends ReportExpense>(expenses: readonly T[], month: Month): T[] => {
  const { from, to } = monthDayRange(month);
  return filterExpenses(expenses, { from, to });
};

// ---------- Presupuestos ----------

export const BUDGET_WARNING_RATIO = 0.8;
export type BudgetLevel = "ok" | "warning" | "exceeded";

/** Alerta suave al 80 % y excedido al 100 % (con tolerancia a errores de punto flotante). */
export function budgetLevel(spent: number, limit: number): BudgetLevel {
  if (limit <= 0) return "ok";
  const eps = 1e-9;
  if (spent >= limit - eps) return "exceeded";
  if (spent >= limit * BUDGET_WARNING_RATIO - eps) return "warning";
  return "ok";
}

export interface BudgetLimit {
  /** `null` = presupuesto mensual global (todas las categorías). */
  categoryId: string | null;
  /** Límite mensual en moneda base (ARS). */
  monthlyLimit: number;
}
export interface BudgetProgress extends BudgetLimit {
  spent: number;
  remaining: number;
  ratio: number;
  level: BudgetLevel;
}

/** Gasto del mes (en ARS, según snapshots) contra cada límite. `monthExpenses` ya debe estar filtrado al mes. */
export function evaluateBudgets(budgets: readonly BudgetLimit[], monthExpenses: readonly ReportExpense[]): BudgetProgress[] {
  return budgets.map((b) => {
    const spent = roundToCurrency(
      monthExpenses.filter((e) => b.categoryId === null || e.categoryId === b.categoryId).reduce((sum, e) => sum + e.baseAmountSnapshot, 0),
      BASE_CURRENCY,
    );
    return {
      ...b,
      spent,
      remaining: roundToCurrency(b.monthlyLimit - spent, BASE_CURRENCY),
      ratio: b.monthlyLimit > 0 ? spent / b.monthlyLimit : 0,
      level: budgetLevel(spent, b.monthlyLimit),
    };
  });
}
