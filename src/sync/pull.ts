import { and, asc, eq, gte } from "drizzle-orm";
import { budgets, categories, customCurrencies, expenses, fxRates, subcategories } from "@/db/schema";
import type { AppDb } from "@/db/types";
import type { PullResponse } from "./protocol";
import { getQuota } from "./quota";
import { toIsoTimestamp } from "./timestamps";

/** Gastos por página. Con más, `hasMore` indica seguir con `since=nextSince`. */
export const PULL_PAGE_LIMIT = 5000;

const iso = (value: string): string => toIsoTimestamp(value) ?? value;
const isoOrNull = (value: string | null): string | null => (value === null ? null : iso(value));

/**
 * Datos del usuario para poblar un dispositivo nuevo (o uno con el navegador limpio).
 * TODA consulta filtra por `user_id`: el id sale de la sesión, nunca de la petición.
 *
 * `since` (ISO, opcional) filtra por `updated_at >= since`. OJO: `updated_at` lo fija el dispositivo que editó, no el
 * servidor; un cambio hecho offline hace días y subido hoy conserva su fecha vieja. Por eso un cliente que quiera estar
 * seguro de no perder nada debe hacer descarga completa (sin `since`) y usar `since` solo para continuar páginas.
 */
export async function pullData(db: AppDb, userId: string, since: string | null, limit = PULL_PAGE_LIMIT): Promise<PullResponse> {
  const serverTime = new Date().toISOString(); // antes de leer: lo que cambie durante la lectura no queda "en el pasado"
  const mine = <T extends { userId: unknown; updatedAt: unknown }>(table: T) =>
    since === null ? eq(table.userId as never, userId) : and(eq(table.userId as never, userId), gte(table.updatedAt as never, since));

  const [cats, subs, exps, fx, buds, cur] = await Promise.all([
    db.select().from(categories).where(mine(categories)),
    db.select().from(subcategories).where(mine(subcategories)),
    db.select().from(expenses).where(mine(expenses)).orderBy(asc(expenses.updatedAt), asc(expenses.id)).limit(limit + 1),
    db.select().from(fxRates).where(mine(fxRates)),
    db.select().from(budgets).where(mine(budgets)),
    db.select().from(customCurrencies).where(mine(customCurrencies)),
  ]);

  const hasMore = exps.length > limit;
  const page = hasMore ? exps.slice(0, limit) : exps;
  const last = page[page.length - 1];

  return {
    categories: cats.map((c) => ({ id: c.id, name: c.name, color: c.color, createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt), deletedAt: isoOrNull(c.deletedAt) })),
    customCurrencies: cur.map((c) => ({
      code: c.code,
      name: c.name,
      symbol: c.symbol,
      flag: c.flag,
      decimals: c.decimals,
      createdAt: iso(c.createdAt),
      updatedAt: iso(c.updatedAt),
      deletedAt: isoOrNull(c.deletedAt),
    })),
    subcategories: subs.map((s) => ({
      id: s.id,
      categoryId: s.categoryId,
      name: s.name,
      createdAt: iso(s.createdAt),
      updatedAt: iso(s.updatedAt),
      deletedAt: isoOrNull(s.deletedAt),
    })),
    expenses: page.map((e) => ({
      id: e.id,
      description: e.description,
      categoryId: e.categoryId,
      subcategoryId: e.subcategoryId,
      currency: e.currency,
      amount: e.amount,
      fxToBaseSnapshot: e.fxToBaseSnapshot,
      baseAmountSnapshot: e.baseAmountSnapshot,
      spentAt: iso(e.spentAt),
      createdAt: iso(e.createdAt),
      updatedAt: iso(e.updatedAt),
      deletedAt: isoOrNull(e.deletedAt),
    })),
    fxRates: fx.map((r) => ({ currency: r.currency, rateToBase: r.rateToBase, updatedAt: iso(r.updatedAt) })),
    budgets: buds.map((b) => ({ scope: b.scope, monthlyLimit: b.monthlyLimit, updatedAt: iso(b.updatedAt), deletedAt: isoOrNull(b.deletedAt) })),
    hasMore,
    nextSince: hasMore && last ? iso(last.updatedAt) : null,
    quota: await getQuota(db, userId),
    serverTime,
  };
}
