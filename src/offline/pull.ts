import type { Quota } from "@/domain";
import {
  budgetPayload,
  categoryPayload,
  currencyPayload,
  expensePayload,
  fxRatePayload,
  pullResponseSchema,
  subcategoryPayload,
} from "@/sync/protocol";
import type { z } from "zod";
import { ownerConflict } from "./account";
import type { GastosDB } from "./db";

export type PullOutcome = "done" | "offline" | "server_error" | "auth" | "not_configured" | "conflict";

export interface PullReport {
  outcome: PullOutcome;
  /** Filas nuevas en este dispositivo. */
  added: number;
  /** Filas locales reemplazadas por una versión más reciente del servidor. */
  updated: number;
  /** Cupo informado por el servidor. */
  quota?: Quota;
  detail?: string;
  /** Otra pestaña ya estaba descargando: no se hizo nada acá. */
  skipped?: boolean;
}

export interface PullOptions {
  fetchImpl?: typeof fetch;
  /** Correo de la sesión: si el dispositivo guarda datos de otra cuenta, no se descarga nada. */
  email?: string;
  url?: string;
}

const MAX_PAGES = 50;

type Exp = z.infer<typeof expensePayload>;
type Fx = z.infer<typeof fxRatePayload>;
type Bud = z.infer<typeof budgetPayload>;

/** Last-Write-Wins: gana la versión estrictamente más nueva; en empate exacto, un borrado gana a una fila viva. */
function incomingWins(local: { updatedAt: string; deletedAt?: string | null } | undefined, incoming: { updatedAt: string; deletedAt?: string | null }): boolean {
  if (!local) return true;
  if (incoming.updatedAt > local.updatedAt) return true;
  return incoming.updatedAt === local.updatedAt && !!incoming.deletedAt && !local.deletedAt;
}

function valid<S extends z.ZodType>(schema: S, rows: unknown[]): z.infer<S>[] {
  const out: z.infer<S>[] = [];
  for (const row of rows) {
    const parsed = schema.safeParse(row);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

const key = (name: string) => name.trim().toLowerCase();

interface Counters {
  added: number;
  updated: number;
}

/**
 * Mezcla una página del servidor en IndexedDB, en una sola transacción.
 *  - Una entidad con cambios locales sin confirmar (pending/error en la cola) NO se toca: lo local se enviará.
 *  - Si no, gana la versión más nueva (LWW por `updatedAt`).
 *  - Un tombstone de algo que este dispositivo no tiene se ignora.
 *  - Categorías/detalles del servidor con el mismo nombre que uno local activo (fusión por nombre) se unifican:
 *    así no aparecen duplicados y los gastos descargados apuntan a la categoría local.
 */
export async function applyPage(db: GastosDB, data: z.infer<typeof pullResponseSchema>): Promise<Counters> {
  const cats = valid(categoryPayload, data.categories);
  const curs = valid(currencyPayload, data.customCurrencies);
  const subs = valid(subcategoryPayload, data.subcategories);
  const exps = valid(expensePayload, data.expenses);
  const fxs = valid(fxRatePayload, data.fxRates);
  const buds = valid(budgetPayload, data.budgets);
  const counters: Counters = { added: 0, updated: 0 };

  await db.transaction("rw", [db.expenses, db.categories, db.subcategories, db.fx_rates, db.budgets, db.custom_currencies, db.sync_queue], async () => {
    const unsent = new Set(
      (await db.sync_queue.where("syncStatus").anyOf("pending", "error").toArray()).map((item) => `${item.entity}:${item.entityId}`),
    );
    const apply = (local: unknown, wins: boolean): boolean => {
      if (!wins) return false;
      if (local) counters.updated++;
      else counters.added++;
      return true;
    };

    // Monedas personalizadas (primero: las demás filas pueden referirlas)
    for (const c of curs) {
      if (unsent.has(`currency:${c.code}`)) continue;
      const local = await db.custom_currencies.get(c.code);
      // Las archivadas SÍ se guardan: los gastos históricos las siguen mostrando con su nombre y bandera.
      if (apply(local, incomingWins(local, c))) await db.custom_currencies.put({ ...c, decimals: local?.decimals ?? c.decimals });
    }

    // Categorías
    const localCats = await db.categories.toArray();
    const catById = new Map(localCats.map((c) => [c.id, c]));
    const activeCatByName = new Map(localCats.filter((c) => c.deletedAt === null).map((c) => [key(c.name), c.id]));
    const catMap = new Map<string, string>(); // id del servidor -> id local equivalente
    for (const c of cats) {
      if (unsent.has(`category:${c.id}`)) continue;
      const local = catById.get(c.id);
      if (!local) {
        if (c.deletedAt) continue;
        const same = activeCatByName.get(key(c.name));
        if (same) {
          catMap.set(c.id, same);
          continue;
        }
      }
      if (apply(local, incomingWins(local, c))) {
        await db.categories.put({ id: c.id, name: c.name, color: c.color ?? local?.color ?? null, createdAt: c.createdAt, updatedAt: c.updatedAt, deletedAt: c.deletedAt });
        if (c.deletedAt === null) activeCatByName.set(key(c.name), c.id);
      }
    }
    const mapCat = (id: string) => catMap.get(id) ?? id;

    // Detalles
    const localSubs = await db.subcategories.toArray();
    const subById = new Map(localSubs.map((s) => [s.id, s]));
    const activeSubByName = new Map(localSubs.filter((s) => s.deletedAt === null).map((s) => [`${s.categoryId}|${key(s.name)}`, s.id]));
    const subMap = new Map<string, string>();
    for (const s of subs) {
      if (unsent.has(`subcategory:${s.id}`)) continue;
      const categoryId = mapCat(s.categoryId);
      const local = subById.get(s.id);
      if (!local) {
        if (s.deletedAt) continue;
        const same = activeSubByName.get(`${categoryId}|${key(s.name)}`);
        if (same) {
          subMap.set(s.id, same);
          continue;
        }
      }
      if (apply(local, incomingWins(local, s))) {
        await db.subcategories.put({ id: s.id, categoryId, name: s.name, createdAt: s.createdAt, updatedAt: s.updatedAt, deletedAt: s.deletedAt });
        if (s.deletedAt === null) activeSubByName.set(`${categoryId}|${key(s.name)}`, s.id);
      }
    }

    // Gastos
    const localExps = await db.expenses.bulkGet(exps.map((e: Exp) => e.id));
    for (const [i, e] of exps.entries()) {
      if (unsent.has(`expense:${e.id}`)) continue;
      const local = localExps[i];
      if (!local && e.deletedAt) continue;
      if (apply(local, incomingWins(local, e))) {
        await db.expenses.put({ ...e, categoryId: mapCat(e.categoryId), subcategoryId: e.subcategoryId === null ? null : (subMap.get(e.subcategoryId) ?? e.subcategoryId) });
      }
    }

    // Cotizaciones
    for (const r of fxs as Fx[]) {
      if (unsent.has(`fx_rate:${r.currency}`)) continue;
      const local = await db.fx_rates.get(r.currency);
      if (apply(local, incomingWins(local, r))) await db.fx_rates.put({ currency: r.currency, rateToBase: r.rateToBase, updatedAt: r.updatedAt });
    }

    // Presupuestos (id = "global" o id de categoría)
    for (const b of buds as Bud[]) {
      const id = b.scope === "global" ? "global" : mapCat(b.scope);
      if (unsent.has(`budget:${b.scope}`) || unsent.has(`budget:${id}`)) continue;
      const local = await db.budgets.get(id);
      if (!local && b.deletedAt) continue;
      if (apply(local, incomingWins(local, b))) {
        await db.budgets.put({ id, categoryId: id === "global" ? null : id, monthlyLimit: b.monthlyLimit, updatedAt: b.updatedAt, deletedAt: b.deletedAt });
      }
    }
  });
  return counters;
}

/**
 * Descarga completa de los datos del usuario desde el servidor y los mezcla en este dispositivo
 * (dispositivo nuevo, navegador limpio, o "Traer de la nube"). Nunca pisa cambios locales sin enviar.
 */
export async function pullOnce(db: GastosDB, options: PullOptions = {}): Promise<PullReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const report: PullReport = { outcome: "done", added: 0, updated: 0 };

  // Datos de otra cuenta en este dispositivo: no se mezcla nada.
  if (options.email && ownerConflict(options.email)) return { ...report, outcome: "conflict" };

  let since: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    let response: Response;
    try {
      const base = options.url ?? "/api/sync";
      response = await fetchImpl(since ? `${base}?since=${encodeURIComponent(since)}` : base, { method: "GET", credentials: "same-origin", cache: "no-store" });
    } catch {
      return { ...report, outcome: "offline" };
    }
    if (response.status === 401 || response.status === 403) return { ...report, outcome: "auth" };
    if (response.status === 503) return { ...report, outcome: "not_configured" };
    const body: unknown = await response.json().catch(() => null);
    const parsed = response.ok ? pullResponseSchema.safeParse(body) : null;
    if (!parsed?.success) return { ...report, outcome: "server_error", detail: `Respuesta inesperada del servidor (${response.status})` };

    const counts = await applyPage(db, parsed.data);
    report.added += counts.added;
    report.updated += counts.updated;
    report.quota = parsed.data.quota;
    if (!parsed.data.hasMore || !parsed.data.nextSince || parsed.data.nextSince === since) break;
    since = parsed.data.nextSince;
  }
  return report;
}
