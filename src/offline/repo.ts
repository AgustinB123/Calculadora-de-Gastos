import {
  BASE_CURRENCY,
  buildFxSnapshot,
  CATEGORY_COLORS,
  CURRENCY_CODE_RE,
  isCurrencyCode,
  pickCategoryColor,
  MAX_AMOUNT,
  MAX_RATE,
  MIN_RATE,
  type CurrencyCode,
  type IsoTimestamp,
  ratesFromList,
  rememberRate,
  resnapshotOnEdit,
  roundToCurrency,
  type FxRates,
  type SyncEntity,
  type SyncOperation,
} from "@/domain";
import type { GastosDB } from "./db";
import type { Budget, Category, CustomCurrency, EntityId, Expense, Subcategory } from "./types";

/** Error de validación apto para mostrar al usuario. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

let lastTick = 0;
/** ISO-8601 estrictamente creciente dentro del proceso: garantiza orden causal en `sync_queue`. */
export function nowIso(): IsoTimestamp {
  lastTick = Math.max(Date.now(), lastTick + 1);
  return new Date(lastTick).toISOString();
}

/** `crypto.randomUUID` solo existe en contextos seguros (https/localhost); fallback para pruebas por LAN. */
export function newId(): EntityId {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const allTables = (db: GastosDB) => [db.expenses, db.categories, db.subcategories, db.fx_rates, db.sync_queue, db.budgets, db.custom_currencies];

export async function enqueue(
  db: GastosDB,
  entity: SyncEntity,
  entityId: EntityId,
  operation: SyncOperation,
  payload: unknown,
  createdAt: IsoTimestamp,
): Promise<void> {
  await db.sync_queue.add({
    opId: newId(),
    entity,
    entityId,
    operation,
    payload,
    syncStatus: "pending",
    retryCount: 0,
    nextAttemptAt: null,
    createdAt,
    lastError: null,
  });
}

/** Los errores de rango del dominio (RangeError) se muestran al usuario como errores de validación. */
function asValidation<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof RangeError) throw new ValidationError(error.message);
    throw error;
  }
}

function cleanName(name: string, label: string): string {
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (trimmed === "") throw new ValidationError(`${label} no puede estar vacío`);
  return trimmed;
}

// ---------- Cotizaciones ----------

export async function loadRates(db: GastosDB): Promise<FxRates> {
  return ratesFromList(await db.fx_rates.toArray());
}

/** Guarda la cotización como "última usada" de la moneda. No hace nada si no cambió. */
export function saveFxRate(db: GastosDB, currency: CurrencyCode, rateToBase: number): Promise<void> {
  return db.transaction("rw", allTables(db), async () => {
    if (currency === BASE_CURRENCY) return;
    const current = await db.fx_rates.get(currency);
    if (current?.rateToBase === rateToBase) return;
    const now = nowIso();
    const entry = rememberRate({}, currency, rateToBase, now)[currency];
    if (!entry) return;
    await db.fx_rates.put(entry);
    await enqueue(db, "fx_rate", currency, "update", entry, now);
  });
}

// ---------- Categorías ----------

/** Devuelve la categoría existente si el nombre ya está en uso (sin distinguir mayúsculas). */
export async function createCategory(db: GastosDB, name: string): Promise<Category> {
  const clean = cleanName(name, "El nombre de la categoría");
  return db.transaction("rw", allTables(db), async () => {
    const existing = (await db.categories.toArray()).find(
      (c) => c.deletedAt === null && c.name.toLowerCase() === clean.toLowerCase(),
    );
    if (existing) return existing;
    const now = nowIso();
    // Color pastel automático: el menos usado entre las categorías activas.
    const color = pickCategoryColor((await db.categories.toArray()).filter((c) => c.deletedAt === null).map((c) => c.color));
    const category: Category = { id: newId(), name: clean, color, createdAt: now, updatedAt: now, deletedAt: null };
    await db.categories.add(category);
    await enqueue(db, "category", category.id, "create", category, now);
    return category;
  });
}

/**
 * Categorías que se precargan en una cuenta nueva (con su color pastel automático, en este orden).
 * "Otros" también es el destino de los gastos de una categoría que se borra.
 */
export const FALLBACK_CATEGORY = "Otros";
export const DEFAULT_CATEGORIES = ["Comida y supermercado", "Transporte", "Salidas y ocio", "Hogar y servicios", "Salud", "Compras", FALLBACK_CATEGORY] as const;

/**
 * Precarga las categorías esenciales SOLO si este dispositivo nunca tuvo ninguna (ni siquiera borrada): así no se vuelven
 * a crear si el usuario las borró a propósito, y no se duplican en un dispositivo que todavía no descargó las suyas
 * (llamar solo después de una descarga exitosa). Devuelve cuántas creó.
 */
export async function seedDefaultCategories(db: GastosDB): Promise<number> {
  if ((await db.categories.count()) > 0) return 0;
  let created = 0;
  for (const name of DEFAULT_CATEGORIES) {
    const before = await db.categories.count();
    await createCategory(db, name);
    created += (await db.categories.count()) - before;
  }
  return created;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export interface DeleteCategoryResult {
  /** Gastos que pasaron a "Otros" (siguen existiendo, con todos sus datos). */
  reassigned: number;
}

/**
 * Borra una categoría sin perder consumos: sus gastos se reasignan a "Otros" (se crea si no existe), sus detalles y su
 * presupuesto se dan de baja, y la categoría queda como borrado lógico (se sincroniza con Neon como cualquier cambio).
 * Todo en una transacción: o se hace completo o no se toca nada.
 */
export function deleteCategory(db: GastosDB, categoryId: EntityId): Promise<DeleteCategoryResult> {
  return db.transaction("rw", allTables(db), async () => {
    const category = await db.categories.get(categoryId);
    if (!category || category.deletedAt !== null) throw new ValidationError("La categoría no existe");
    const affected = (await db.expenses.where("categoryId").equals(categoryId).toArray()).filter((e) => e.deletedAt === null);
    if (sameName(category.name, FALLBACK_CATEGORY) && affected.length > 0) {
      throw new ValidationError(`No se puede borrar "${FALLBACK_CATEGORY}" mientras tenga gastos: es donde van los de las categorías borradas`);
    }

    let reassigned = 0;
    if (affected.length > 0) {
      const fallback = await createCategory(db, FALLBACK_CATEGORY); // devuelve la existente si ya hay una
      for (const e of affected) {
        const now = nowIso();
        const next: Expense = { ...e, categoryId: fallback.id, subcategoryId: null, updatedAt: now };
        await db.expenses.put(next);
        await enqueue(db, "expense", e.id, "update", next, now);
        reassigned++;
      }
    }
    for (const sub of (await db.subcategories.where("categoryId").equals(categoryId).toArray()).filter((s) => s.deletedAt === null)) {
      const now = nowIso();
      const next: Subcategory = { ...sub, deletedAt: now, updatedAt: now };
      await db.subcategories.put(next);
      await enqueue(db, "subcategory", sub.id, "delete", next, now);
    }
    await removeBudget(db, categoryId);
    const now = nowIso();
    const next: Category = { ...category, deletedAt: now, updatedAt: now };
    await db.categories.put(next);
    await enqueue(db, "category", categoryId, "delete", next, now);
    return { reassigned };
  });
}

/** Cambia el color de una categoría (elegido de la paleta pastel). */
export async function setCategoryColor(db: GastosDB, categoryId: EntityId, color: string): Promise<Category> {
  if (!(CATEGORY_COLORS as readonly string[]).includes(color)) throw new ValidationError("Color no disponible");
  return db.transaction("rw", allTables(db), async () => {
    const current = await db.categories.get(categoryId);
    if (!current || current.deletedAt !== null) throw new ValidationError("La categoría no existe");
    const now = nowIso();
    const next: Category = { ...current, color, updatedAt: now };
    await db.categories.put(next);
    await enqueue(db, "category", next.id, "update", next, now);
    return next;
  });
}

export async function createSubcategory(db: GastosDB, categoryId: EntityId, name: string): Promise<Subcategory> {
  const clean = cleanName(name, "El nombre del detalle");
  return db.transaction("rw", allTables(db), async () => {
    const parent = await db.categories.get(categoryId);
    if (!parent || parent.deletedAt !== null) throw new ValidationError("La categoría no existe");
    const existing = (await db.subcategories.where("categoryId").equals(categoryId).toArray()).find(
      (s) => s.deletedAt === null && s.name.toLowerCase() === clean.toLowerCase(),
    );
    if (existing) return existing;
    const now = nowIso();
    const sub: Subcategory = { id: newId(), categoryId, name: clean, createdAt: now, updatedAt: now, deletedAt: null };
    await db.subcategories.add(sub);
    await enqueue(db, "subcategory", sub.id, "create", sub, now);
    return sub;
  });
}

// ---------- Gastos ----------

export interface ExpenseInput {
  description: string;
  categoryId: EntityId;
  subcategoryId: EntityId | null;
  currency: CurrencyCode;
  amount: number;
  /** Cotización usada (se congela en el gasto). Ignorada para la moneda base. */
  rateToBase: number;
  spentAt: IsoTimestamp;
}

export type ExpenseEdit = Partial<Omit<ExpenseInput, "rateToBase">> & { rateToBase?: number };

async function assertCategoryPair(db: GastosDB, categoryId: EntityId, subcategoryId: EntityId | null): Promise<void> {
  const category = await db.categories.get(categoryId);
  if (!category || category.deletedAt !== null) throw new ValidationError("Elegí una categoría válida");
  if (subcategoryId === null) return;
  const sub = await db.subcategories.get(subcategoryId);
  if (!sub || sub.deletedAt !== null || sub.categoryId !== categoryId) {
    throw new ValidationError("El detalle no pertenece a la categoría elegida");
  }
}

function assertAmount(amount: number): void {
  if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError("El monto debe ser mayor a 0");
  if (amount > MAX_AMOUNT) throw new ValidationError("El monto es demasiado grande");
}

function assertRate(currency: CurrencyCode, rate: number | undefined): void {
  if (currency === BASE_CURRENCY) return;
  if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
    throw new ValidationError(`Ingresá la cotización de ${currency}`);
  }
  if (rate < MIN_RATE || rate > MAX_RATE) throw new ValidationError("La cotización está fuera de rango");
}

/** Para gastos NUEVOS: la moneda debe ser integrada o una personalizada activa (las archivadas solo sirven para el historial). */
async function assertCurrencyUsable(db: GastosDB, code: CurrencyCode): Promise<void> {
  if (isCurrencyCode(code)) return;
  const row = await db.custom_currencies.get(code);
  if (!row || row.deletedAt !== null) throw new ValidationError("Moneda no disponible: está archivada o no existe");
}

export async function createExpense(db: GastosDB, input: ExpenseInput): Promise<Expense> {
  const description = cleanName(input.description, "La descripción");
  assertAmount(input.amount);
  assertRate(input.currency, input.rateToBase);

  return db.transaction("rw", allTables(db), async () => {
    await assertCategoryPair(db, input.categoryId, input.subcategoryId);
    await assertCurrencyUsable(db, input.currency);
    const amount = roundToCurrency(input.amount, input.currency);
    const snapshot = asValidation(() => buildFxSnapshot(amount, input.currency, input.rateToBase));
    const now = nowIso();
    const expense: Expense = {
      id: newId(),
      description,
      categoryId: input.categoryId,
      subcategoryId: input.subcategoryId,
      amount,
      spentAt: input.spentAt,
      ...snapshot,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    await db.expenses.add(expense);
    await enqueue(db, "expense", expense.id, "create", expense, now);
    // "Última cotización usada": se memoriza solo al crear (editar un gasto viejo no pisa la tasa vigente).
    await saveFxRate(db, input.currency, snapshot.fxToBaseSnapshot);
    return expense;
  });
}

export function updateExpense(db: GastosDB, id: EntityId, edit: ExpenseEdit): Promise<Expense> {
  return db.transaction("rw", allTables(db), async () => {
    const current = await db.expenses.get(id);
    if (!current || current.deletedAt !== null) throw new ValidationError("El gasto ya no existe");

    const description = edit.description === undefined ? current.description : cleanName(edit.description, "La descripción");
    const categoryId = edit.categoryId ?? current.categoryId;
    const subcategoryId =
      edit.subcategoryId !== undefined ? edit.subcategoryId : edit.categoryId !== undefined && edit.categoryId !== current.categoryId ? null : current.subcategoryId;
    await assertCategoryPair(db, categoryId, subcategoryId);

    const currency = edit.currency ?? current.currency;
    if (currency !== current.currency) await assertCurrencyUsable(db, currency);
    if (edit.amount !== undefined) assertAmount(edit.amount);
    if (currency !== current.currency) assertRate(currency, edit.rateToBase);
    if (edit.rateToBase !== undefined) assertRate(currency, edit.rateToBase);

    const rounded = edit.amount === undefined ? current.amount : roundToCurrency(edit.amount, currency);
    const snapshot = asValidation(() => resnapshotOnEdit(current, { amount: rounded, currency, rateToBase: edit.rateToBase }));

    const now = nowIso();
    const next: Expense = {
      ...current,
      ...snapshot,
      description,
      categoryId,
      subcategoryId,
      spentAt: edit.spentAt ?? current.spentAt,
      updatedAt: now,
    };
    await db.expenses.put(next);
    await enqueue(db, "expense", id, "update", next, now);
    return next;
  });
}

/** Borrado lógico: el registro queda con `deletedAt` para que la sync propague la baja. */
export function deleteExpense(db: GastosDB, id: EntityId): Promise<void> {
  return db.transaction("rw", allTables(db), async () => {
    const current = await db.expenses.get(id);
    if (!current || current.deletedAt !== null) return;
    const now = nowIso();
    const next: Expense = { ...current, deletedAt: now, updatedAt: now };
    await db.expenses.put(next);
    await enqueue(db, "expense", id, "delete", next, now);
  });
}

// ---------- Presupuestos ----------

/** Crea o actualiza el límite mensual (en ARS). `categoryId = null` es el presupuesto global. */
export async function setBudget(db: GastosDB, categoryId: EntityId | null, monthlyLimit: number): Promise<Budget> {
  if (!Number.isFinite(monthlyLimit) || monthlyLimit <= 0) throw new ValidationError("El límite debe ser mayor a 0");
  return db.transaction("rw", allTables(db), async () => {
    if (categoryId !== null) {
      const category = await db.categories.get(categoryId);
      if (!category || category.deletedAt !== null) throw new ValidationError("La categoría no existe");
    }
    const budget: Budget = {
      id: categoryId ?? "global",
      categoryId,
      monthlyLimit: roundToCurrency(monthlyLimit, BASE_CURRENCY),
      updatedAt: nowIso(),
      deletedAt: null,
    };
    await db.budgets.put(budget);
    await enqueue(db, "budget", budget.id, "update", budgetPayload(budget), budget.updatedAt);
    return budget;
  });
}

/** Payload de sync de un presupuesto (coincide con `budgetPayload` del protocolo). */
export function budgetPayload(b: Budget) {
  return { scope: b.id, monthlyLimit: b.monthlyLimit, updatedAt: b.updatedAt, deletedAt: b.deletedAt ?? null };
}

/** Quita el presupuesto dejando un tombstone (así el borrado se sincroniza en vez de "resucitar" desde el servidor). */
export async function removeBudget(db: GastosDB, categoryId: EntityId | null): Promise<void> {
  await db.transaction("rw", allTables(db), async () => {
    const current = await db.budgets.get(categoryId ?? "global");
    if (!current || current.deletedAt) return;
    const now = nowIso();
    const next: Budget = { ...current, updatedAt: now, deletedAt: now };
    await db.budgets.put(next);
    await enqueue(db, "budget", next.id, "delete", budgetPayload(next), now);
  });
}

// ---------- Monedas personalizadas ----------

export interface CurrencyInput {
  code: string;
  name: string;
  symbol: string;
  flag: string;
  /** 0 (sin decimales) a 4. Se fija al crear: los gastos ya cargados se redondearon con ese valor. */
  decimals?: number;
}

/** Normaliza lo que escribió el usuario a un código válido (`Dólar físico` -> `DOLARFISICO`). */
export function suggestCurrencyCode(name: string): string {
  const base = name.normalize("NFD").replace(/\p{Diacritic}/gu, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return (/^[A-Z]/.test(base) ? base : `X${base}`).slice(0, 10).padEnd(3, "X");
}

/**
 * Crea una moneda personalizada. Si el código pertenece a una archivada, la reactiva (conserva sus decimales).
 * Nunca toca gastos existentes.
 */
export async function createCustomCurrency(db: GastosDB, input: CurrencyInput): Promise<CustomCurrency> {
  const code = input.code.trim().toUpperCase();
  const name = cleanName(input.name, "El nombre de la moneda");
  const symbol = input.symbol.trim();
  const flag = input.flag.trim();
  if (!CURRENCY_CODE_RE.test(code)) throw new ValidationError("El código debe tener 3 a 10 letras o números y empezar con una letra");
  if (isCurrencyCode(code)) throw new ValidationError("Ese código ya lo usa una moneda integrada");
  if (name.length > 40) throw new ValidationError("El nombre es demasiado largo (máximo 40)");
  if (symbol === "" || symbol.length > 6) throw new ValidationError("El símbolo debe tener entre 1 y 6 caracteres");
  if (flag === "" || flag.length > 16) throw new ValidationError("Elegí una bandera o ícono");
  const decimals = input.decimals ?? 2;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 4) throw new ValidationError("Los decimales van de 0 a 4");

  return db.transaction("rw", allTables(db), async () => {
    const existing = await db.custom_currencies.get(code);
    if (existing && existing.deletedAt === null) throw new ValidationError("Ya tenés una moneda con ese código");
    const now = nowIso();
    const row: CustomCurrency = {
      code,
      name,
      symbol,
      flag,
      decimals: existing?.decimals ?? decimals,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deletedAt: null,
    };
    await db.custom_currencies.put(row);
    await enqueue(db, "currency", code, existing ? "update" : "create", row, now);
    return row;
  });
}

/**
 * "Eliminar" = archivar: la moneda deja de ofrecerse para gastos nuevos, pero los gastos históricos, sus snapshots
 * y la última cotización se conservan intactos (y siguen mostrándose con su nombre y bandera).
 */
export function archiveCustomCurrency(db: GastosDB, code: CurrencyCode): Promise<void> {
  return db.transaction("rw", allTables(db), async () => {
    const current = await db.custom_currencies.get(code);
    if (!current || current.deletedAt !== null) return;
    const now = nowIso();
    const next: CustomCurrency = { ...current, updatedAt: now, deletedAt: now };
    await db.custom_currencies.put(next);
    await enqueue(db, "currency", code, "delete", next, now);
  });
}

export async function loadCustomCurrencies(db: GastosDB): Promise<CustomCurrency[]> {
  return (await db.custom_currencies.toArray()).sort((a, b) => a.name.localeCompare(b.name, "es"));
}
