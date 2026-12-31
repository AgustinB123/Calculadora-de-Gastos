import { z } from "zod";
import "@/domain/zod-setup";
import { isSnapshotConsistent, type CurrencyCode, type IsoTimestamp } from "@/domain";
import { categoryPayload, currencyPayload, expensePayload, fxRatePayload, subcategoryPayload } from "@/sync/protocol";
import type { GastosDB } from "./db";
import { allTables, budgetPayload, enqueue, nowIso } from "./repo";
import type { Budget, Category, CustomCurrency, EntityId, Expense, FxRate, Subcategory } from "./types";

export const BACKUP_APP = "gastos-pwa";
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 25 * 1024 * 1024;

/** Error con mensaje apto para mostrar al usuario. Nunca deja datos a medio escribir. */
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

const budgetSchema = z.object({
  id: z.string().min(1).max(64),
  categoryId: z.uuid().nullable(),
  monthlyLimit: z.number().positive().max(1e14),
  updatedAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), "fecha inválida"),
  deletedAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), "fecha inválida").nullable().optional(),
});

const backupSchema = z.object({
  app: z.literal(BACKUP_APP),
  version: z.literal(BACKUP_VERSION),
  exportedAt: z.string(),
  data: z.object({
    categories: z.array(categoryPayload).max(100_000),
    subcategories: z.array(subcategoryPayload).max(100_000),
    expenses: z.array(expensePayload).max(500_000),
    fxRates: z.array(fxRatePayload).max(100),
    budgets: z.array(budgetSchema).max(10_000),
    /** Opcional: los respaldos anteriores a las monedas personalizadas no lo traen. */
    customCurrencies: z.array(currencyPayload).max(200).default([]),
  }),
});
export type BackupFile = z.infer<typeof backupSchema>;

export interface LocalSnapshot {
  categories: Category[];
  subcategories: Subcategory[];
  expenses: Expense[];
  fxRates: FxRate[];
  budgets: Budget[];
  customCurrencies: CustomCurrency[];
}

// ---------- Exportar ----------

/** Incluye también los borrados lógicos: así un restauro posterior no "resucita" gastos eliminados. */
export async function readSnapshot(db: GastosDB): Promise<LocalSnapshot> {
  const [categories, subcategories, expenses, fxRates, budgets, customCurrencies] = await Promise.all([
    db.categories.toArray(),
    db.subcategories.toArray(),
    db.expenses.toArray(),
    db.fx_rates.toArray(),
    db.budgets.toArray(),
    db.custom_currencies.toArray(),
  ]);
  return { categories, subcategories, expenses, fxRates, budgets, customCurrencies };
}

export async function exportBackup(db: GastosDB, now: Date = new Date()): Promise<BackupFile> {
  return { app: BACKUP_APP, version: BACKUP_VERSION, exportedAt: now.toISOString(), data: await readSnapshot(db) };
}

// ---------- Leer / validar ----------

export function parseBackup(text: string): BackupFile {
  if (text.length > MAX_BACKUP_BYTES) throw new BackupError("El archivo es demasiado grande para ser un respaldo válido");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new BackupError("El archivo no es un JSON válido");
  }
  const parsed = backupSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.join(".") || "archivo";
    throw new BackupError(`No es un respaldo válido de esta app (${where}: ${issue?.message ?? "formato incorrecto"})`);
  }
  for (const e of parsed.data.data.expenses) {
    if (!isSnapshotConsistent(e.amount, e.fxToBaseSnapshot, e.baseAmountSnapshot)) {
      throw new BackupError(`El gasto "${e.description}" tiene un snapshot de cotización inconsistente`);
    }
  }
  return parsed.data;
}

// ---------- Restaurar (fusión, nunca reemplazo) ----------

export interface Write<T> {
  row: T;
  kind: "create" | "update";
}
export interface RestorePlan {
  categories: Write<Category>[];
  subcategories: Write<Subcategory>[];
  expenses: Write<Expense>[];
  fxRates: Write<FxRate>[];
  budgets: Write<Budget>[];
  customCurrencies: Write<CustomCurrency>[];
  /** Cuántas filas del respaldo se descartan por ser más viejas o iguales a las locales. */
  skipped: number;
  /** Categorías/detalles del respaldo que se unieron a una existente con el mismo nombre. */
  merged: number;
}

const norm = (name: string) => name.trim().toLowerCase();
const newer = (incoming: IsoTimestamp, current: IsoTimestamp) => Date.parse(incoming) > Date.parse(current);

/**
 * Calcula qué escribir sin tocar la base (función pura, base del "vista previa").
 * Regla por fila: Last-Write-Wins por `updatedAt`; igual o más viejo = se ignora (por eso restaurar dos veces no cambia nada).
 * Categorías/detalles con el mismo nombre que uno activo local se fusionan y se remapean las referencias.
 */
export function computeRestore(local: LocalSnapshot, backup: BackupFile): RestorePlan {
  const plan: RestorePlan = { categories: [], subcategories: [], expenses: [], fxRates: [], budgets: [], customCurrencies: [], skipped: 0, merged: 0 };
  const { data } = backup;

  const localCur = new Map(local.customCurrencies.map((c) => [c.code, c]));
  for (const c of data.customCurrencies) {
    const existing = localCur.get(c.code);
    if (existing && !newer(c.updatedAt, existing.updatedAt)) plan.skipped++;
    else plan.customCurrencies.push({ row: { ...c, decimals: existing?.decimals ?? c.decimals }, kind: existing ? "update" : "create" });
  }

  const localCat = new Map(local.categories.map((c) => [c.id, c]));
  const activeCatByName = new Map(local.categories.filter((c) => c.deletedAt === null).map((c) => [norm(c.name), c.id]));
  const catRemap = new Map<EntityId, EntityId>();

  for (const c of data.categories) {
    const existing = localCat.get(c.id);
    if (!existing && c.deletedAt === null) {
      const sameName = activeCatByName.get(norm(c.name));
      if (sameName) {
        catRemap.set(c.id, sameName);
        plan.merged++;
        continue;
      }
    }
    if (existing && !newer(c.updatedAt, existing.updatedAt)) plan.skipped++;
    else {
      plan.categories.push({ row: c, kind: existing ? "update" : "create" });
      if (!existing && c.deletedAt === null) activeCatByName.set(norm(c.name), c.id);
    }
  }
  const cat = (id: EntityId) => catRemap.get(id) ?? id;

  const localSub = new Map(local.subcategories.map((s) => [s.id, s]));
  const activeSubByKey = new Map(local.subcategories.filter((s) => s.deletedAt === null).map((s) => [`${s.categoryId}|${norm(s.name)}`, s.id]));
  const subRemap = new Map<EntityId, EntityId>();

  for (const s of data.subcategories) {
    const categoryId = cat(s.categoryId);
    const existing = localSub.get(s.id);
    if (!existing && s.deletedAt === null) {
      const sameName = activeSubByKey.get(`${categoryId}|${norm(s.name)}`);
      if (sameName) {
        subRemap.set(s.id, sameName);
        plan.merged++;
        continue;
      }
    }
    if (existing && !newer(s.updatedAt, existing.updatedAt)) plan.skipped++;
    else {
      plan.subcategories.push({ row: { ...s, categoryId }, kind: existing ? "update" : "create" });
      if (!existing && s.deletedAt === null) activeSubByKey.set(`${categoryId}|${norm(s.name)}`, s.id);
    }
  }
  const sub = (id: EntityId | null) => (id === null ? null : (subRemap.get(id) ?? id));

  // Integridad referencial: todo padre debe existir en la base local o en lo que se va a escribir.
  const knownCats = new Set([...local.categories.map((c) => c.id), ...plan.categories.map((w) => w.row.id)]);
  const knownSubs = new Set([...local.subcategories.map((s) => s.id), ...plan.subcategories.map((w) => w.row.id)]);
  for (const w of plan.subcategories) {
    if (!knownCats.has(w.row.categoryId)) throw new BackupError(`El detalle "${w.row.name}" referencia una categoría que no existe`);
  }

  const localExp = new Map(local.expenses.map((e) => [e.id, e]));
  for (const e of data.expenses) {
    const row: Expense = { ...e, categoryId: cat(e.categoryId), subcategoryId: sub(e.subcategoryId) };
    if (!knownCats.has(row.categoryId)) throw new BackupError(`El gasto "${e.description}" referencia una categoría que no existe`);
    if (row.subcategoryId !== null && !knownSubs.has(row.subcategoryId)) throw new BackupError(`El gasto "${e.description}" referencia un detalle que no existe`);
    const existing = localExp.get(e.id);
    if (existing && !newer(e.updatedAt, existing.updatedAt)) plan.skipped++;
    else plan.expenses.push({ row, kind: existing ? "update" : "create" });
  }

  const localFx = new Map<CurrencyCode, FxRate>(local.fxRates.map((r) => [r.currency, r]));
  for (const r of data.fxRates) {
    const existing = localFx.get(r.currency);
    if (existing && !newer(r.updatedAt, existing.updatedAt)) plan.skipped++;
    else plan.fxRates.push({ row: r, kind: existing ? "update" : "create" });
  }

  const localBudget = new Map(local.budgets.map((b) => [b.id, b]));
  for (const b of data.budgets) {
    const categoryId = b.categoryId === null ? null : cat(b.categoryId);
    if (categoryId !== null && !knownCats.has(categoryId)) continue; // presupuesto huérfano: se omite sin invalidar el resto
    const row: Budget = { id: categoryId ?? "global", categoryId, monthlyLimit: b.monthlyLimit, updatedAt: b.updatedAt, deletedAt: b.deletedAt ?? null };
    const existing = localBudget.get(row.id);
    if (existing && !newer(row.updatedAt, existing.updatedAt)) plan.skipped++;
    else plan.budgets.push({ row, kind: existing ? "update" : "create" });
  }

  return plan;
}

export async function previewRestore(db: GastosDB, backup: BackupFile): Promise<RestorePlan> {
  return computeRestore(await readSnapshot(db), backup);
}

/**
 * Aplica la restauración en UNA transacción (todo o nada) y encola en `sync_queue` cada fila escrita
 * (padres antes que hijos) para que el servidor converja.
 */
export async function restoreBackup(db: GastosDB, backup: BackupFile): Promise<RestorePlan> {
  return db.transaction("rw", allTables(db), async () => {
    const plan = computeRestore(await readSnapshot(db), backup);
    const opFor = (w: Write<{ deletedAt: IsoTimestamp | null }>) => (w.row.deletedAt ? "delete" : w.kind);

    for (const w of plan.customCurrencies) {
      await db.custom_currencies.put(w.row);
      await enqueue(db, "currency", w.row.code, opFor(w), w.row, nowIso());
    }
    for (const w of plan.categories) {
      await db.categories.put(w.row);
      await enqueue(db, "category", w.row.id, opFor(w), w.row, nowIso());
    }
    for (const w of plan.subcategories) {
      await db.subcategories.put(w.row);
      await enqueue(db, "subcategory", w.row.id, opFor(w), w.row, nowIso());
    }
    for (const w of plan.fxRates) {
      await db.fx_rates.put(w.row);
      await enqueue(db, "fx_rate", w.row.currency, "update", w.row, nowIso());
    }
    for (const w of plan.expenses) {
      await db.expenses.put(w.row);
      await enqueue(db, "expense", w.row.id, opFor(w), w.row, nowIso());
    }
    for (const w of plan.budgets) {
      await db.budgets.put(w.row);
      await enqueue(db, "budget", w.row.id, w.row.deletedAt ? "delete" : "update", budgetPayload(w.row), nowIso());
    }
    return plan;
  });
}

export function planTotals(plan: RestorePlan): { added: number; updated: number } {
  const all = [plan.categories, plan.subcategories, plan.expenses, plan.fxRates, plan.budgets, plan.customCurrencies].flat() as Write<unknown>[];
  return { added: all.filter((w) => w.kind === "create").length, updated: all.filter((w) => w.kind === "update").length };
}
