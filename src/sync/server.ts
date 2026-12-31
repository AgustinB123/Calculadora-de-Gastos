import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import type { AppDb, AppTx } from "@/db/types";
import { BASE_CURRENCY, isCurrencyCode, isSnapshotConsistent, quotaExceededMessage, SYNC_ENTITY_RANK, type IsoTimestamp } from "@/domain";
import {
  opIdProbe,
  syncOpSchema,
  syncRequestSchema,
  type OpResult,
  type SyncOp,
  type SyncResponse,
} from "./protocol";
import { pgCode } from "./errors";
import { getQuota, lockUserQuota } from "./quota";
import { toIsoTimestamp } from "./timestamps";

const { categories, subcategories, expenses, fxRates, syncQueue, entityAliases, budgets, customCurrencies } = schema;

/** Cualquier driver de Drizzle para Postgres con transacciones (Neon WebSocket en prod, PGlite en tests). */
export type SyncDb = AppDb;
type Tx = AppTx;
type Outcome = Omit<OpResult, "opId">;

/** Error con mensaje seguro para devolver al cliente. */
class OpError extends Error {
  constructor(
    message: string,
    readonly code?: "quota_exceeded",
  ) {
    super(message);
  }
}

// ---------- Helpers ----------

/**
 * Last-Write-Wins: la fila entrante pisa a la guardada solo si es estrictamente más nueva.
 * Ante empate exacto, un borrado gana a una fila viva (el tombstone no "resucita" por un duplicado viejo).
 */
function lww(updatedAt: PgColumn, deletedAt: PgColumn | null, incoming: { updatedAt: IsoTimestamp; deletedAt?: IsoTimestamp | null }): SQL {
  const newer = sql`${updatedAt} < ${incoming.updatedAt}::timestamptz`;
  if (!deletedAt || !incoming.deletedAt) return newer;
  return sql`(${newer} or (${updatedAt} = ${incoming.updatedAt}::timestamptz and ${deletedAt} is null))`;
}

async function canonicalId(tx: Tx, userId: string, entity: "category" | "subcategory", id: string): Promise<string> {
  const [row] = await tx
    .select({ id: entityAliases.canonicalId })
    .from(entityAliases)
    .where(and(eq(entityAliases.userId, userId), eq(entityAliases.entity, entity), eq(entityAliases.aliasId, id)))
    .limit(1);
  return row?.id ?? id;
}

async function addAlias(tx: Tx, userId: string, entity: "category" | "subcategory", aliasId: string, canonical: string): Promise<void> {
  await tx.insert(entityAliases).values({ userId, entity, aliasId, canonicalId: canonical }).onConflictDoNothing();
}

function applied(row: { updatedAt: string } | undefined): Outcome {
  return row ? { status: "applied", serverUpdatedAt: toIsoTimestamp(row.updatedAt) ?? row.updatedAt } : { status: "stale" };
}

/**
 * Los ids los genera el cliente: si otro usuario ya usa ese id, se rechaza (nunca se pisa ni se revela una fila ajena).
 * `ownerId` es el dueño de la fila existente con ese id, o undefined si el id está libre.
 */
function assertNotForeign(ownerId: string | undefined, userId: string): void {
  if (ownerId !== undefined && ownerId !== userId) throw new OpError("Identificador no disponible");
}

function assertConsistent(op: SyncOp, deletedAt: string | null, id: string): void {
  if (op.entityId !== id) throw new OpError("entityId no coincide con el payload");
  if (op.operation === "delete" && deletedAt === null) throw new OpError("Un borrado requiere deletedAt");
}

// ---------- Handlers por entidad ----------

type Of<E extends SyncOp["entity"]> = Extract<SyncOp, { entity: E }>;

async function applyCategory(tx: Tx, userId: string, op: Of<"category">): Promise<Outcome> {
  const p = op.payload;
  assertConsistent(op, p.deletedAt, p.id);

  const [taken] = await tx.select({ userId: categories.userId }).from(categories).where(eq(categories.id, p.id)).limit(1);
  assertNotForeign(taken?.userId, userId);

  const aliased = await canonicalId(tx, userId, "category", p.id);
  if (aliased === p.id && p.deletedAt === null) {
    if (!taken) {
      const [same] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(and(eq(categories.userId, userId), isNull(categories.deletedAt), sql`lower(${categories.name}) = lower(${p.name})`))
        .limit(1);
      if (same) {
        await addAlias(tx, userId, "category", p.id, same.id);
        return { status: "merged", canonicalId: same.id };
      }
    }
  }

  const [row] = await tx
    .insert(categories)
    .values({ id: aliased, userId, name: p.name, color: p.color ?? null, createdAt: p.createdAt, updatedAt: p.updatedAt, deletedAt: p.deletedAt })
    .onConflictDoUpdate({
      target: categories.id,
      set: { name: p.name, color: p.color ?? null, updatedAt: p.updatedAt, deletedAt: p.deletedAt },
      setWhere: and(eq(categories.userId, userId), lww(categories.updatedAt, categories.deletedAt, p)),
    })
    .returning({ updatedAt: categories.updatedAt });
  return applied(row);
}

/** Una moneda personalizada debe existir (activa o archivada) para este usuario antes de usarla en cotizaciones o gastos. */
async function requireCurrency(tx: Tx, userId: string, code: string): Promise<void> {
  if (isCurrencyCode(code)) return;
  const [row] = await tx
    .select({ code: customCurrencies.code })
    .from(customCurrencies)
    .where(and(eq(customCurrencies.userId, userId), eq(customCurrencies.code, code)))
    .limit(1);
  if (!row) throw new OpError("La moneda personalizada no existe en el servidor");
}

async function requireCategory(tx: Tx, userId: string, id: string): Promise<void> {
  const [row] = await tx
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, id), eq(categories.userId, userId)))
    .limit(1);
  if (!row) throw new OpError("La categoría no existe en el servidor");
}

async function applySubcategory(tx: Tx, userId: string, op: Of<"subcategory">): Promise<Outcome> {
  const p = op.payload;
  assertConsistent(op, p.deletedAt, p.id);

  const categoryId = await canonicalId(tx, userId, "category", p.categoryId);
  await requireCategory(tx, userId, categoryId);

  const [taken] = await tx.select({ userId: subcategories.userId }).from(subcategories).where(eq(subcategories.id, p.id)).limit(1);
  assertNotForeign(taken?.userId, userId);

  const aliased = await canonicalId(tx, userId, "subcategory", p.id);
  if (aliased === p.id && p.deletedAt === null) {
    if (!taken) {
      const [same] = await tx
        .select({ id: subcategories.id })
        .from(subcategories)
        .where(
          and(
            eq(subcategories.userId, userId),
            eq(subcategories.categoryId, categoryId),
            isNull(subcategories.deletedAt),
            sql`lower(${subcategories.name}) = lower(${p.name})`,
          ),
        )
        .limit(1);
      if (same) {
        await addAlias(tx, userId, "subcategory", p.id, same.id);
        return { status: "merged", canonicalId: same.id };
      }
    }
  }

  const [row] = await tx
    .insert(subcategories)
    .values({ id: aliased, userId, categoryId, name: p.name, createdAt: p.createdAt, updatedAt: p.updatedAt, deletedAt: p.deletedAt })
    .onConflictDoUpdate({
      target: subcategories.id,
      set: { categoryId, name: p.name, updatedAt: p.updatedAt, deletedAt: p.deletedAt },
      setWhere: and(eq(subcategories.userId, userId), lww(subcategories.updatedAt, subcategories.deletedAt, p)),
    })
    .returning({ updatedAt: subcategories.updatedAt });
  return applied(row);
}

async function applyExpense(tx: Tx, userId: string, op: Of<"expense">): Promise<Outcome> {
  const p = op.payload;
  assertConsistent(op, p.deletedAt, p.id);

  if (p.currency === BASE_CURRENCY && p.fxToBaseSnapshot !== 1) throw new OpError("La moneda base debe tener cotización 1");
  await requireCurrency(tx, userId, p.currency);
  if (!isSnapshotConsistent(p.amount, p.fxToBaseSnapshot, p.baseAmountSnapshot)) {
    throw new OpError("El snapshot de cotización es inconsistente con el monto");
  }

  // Todo lo que pueda dejar un gasto activo (alta, o reactivar uno borrado) pasa por el cupo, con el usuario bloqueado.
  if (p.deletedAt === null) await lockUserQuota(tx, userId);
  const [taken] = await tx.select({ userId: expenses.userId, deletedAt: expenses.deletedAt }).from(expenses).where(eq(expenses.id, p.id)).limit(1);
  assertNotForeign(taken?.userId, userId);

  const categoryId = await canonicalId(tx, userId, "category", p.categoryId);
  await requireCategory(tx, userId, categoryId);

  // Editar un gasto que ya está activo, o borrar, no suma nada: solo se controla lo que agrega un gasto activo nuevo.
  const addsActive = p.deletedAt === null && (!taken || taken.deletedAt !== null);
  if (addsActive) {
    const quota = await getQuota(tx, userId);
    if (quota.limit !== null && quota.used >= quota.limit) throw new OpError(quotaExceededMessage(quota.limit), "quota_exceeded");
  }

  let subcategoryId: string | null = null;
  if (p.subcategoryId !== null) {
    subcategoryId = await canonicalId(tx, userId, "subcategory", p.subcategoryId);
    const [sub] = await tx
      .select({ categoryId: subcategories.categoryId })
      .from(subcategories)
      .where(and(eq(subcategories.id, subcategoryId), eq(subcategories.userId, userId)))
      .limit(1);
    if (!sub) throw new OpError("El detalle no existe en el servidor");
    if (sub.categoryId !== categoryId) throw new OpError("El detalle no pertenece a la categoría");
  }

  const values = {
    description: p.description,
    categoryId,
    subcategoryId,
    currency: p.currency,
    amount: p.amount,
    fxToBaseSnapshot: p.fxToBaseSnapshot,
    baseAmountSnapshot: p.baseAmountSnapshot,
    spentAt: p.spentAt,
    updatedAt: p.updatedAt,
    deletedAt: p.deletedAt,
  };
  const [row] = await tx
    .insert(expenses)
    .values({ id: p.id, userId, createdAt: p.createdAt, ...values })
    .onConflictDoUpdate({ target: expenses.id, set: values, setWhere: and(eq(expenses.userId, userId), lww(expenses.updatedAt, expenses.deletedAt, p)) })
    .returning({ updatedAt: expenses.updatedAt });
  return applied(row);
}

async function applyFxRate(tx: Tx, userId: string, op: Of<"fx_rate">): Promise<Outcome> {
  const p = op.payload;
  if (op.entityId !== p.currency) throw new OpError("entityId no coincide con el payload");
  if (p.currency === BASE_CURRENCY) throw new OpError("La moneda base no tiene cotización");
  await requireCurrency(tx, userId, p.currency);

  const [row] = await tx
    .insert(fxRates)
    .values({ userId, currency: p.currency, rateToBase: p.rateToBase, updatedAt: p.updatedAt })
    .onConflictDoUpdate({
      target: [fxRates.userId, fxRates.currency],
      set: { rateToBase: p.rateToBase, updatedAt: p.updatedAt },
      setWhere: lww(fxRates.updatedAt, null, p),
    })
    .returning({ updatedAt: fxRates.updatedAt });
  return applied(row);
}

async function applyCurrency(tx: Tx, userId: string, op: Of<"currency">): Promise<Outcome> {
  const p = op.payload;
  if (op.entityId !== p.code) throw new OpError("entityId no coincide con el payload");
  if (op.operation === "delete" && p.deletedAt === null) throw new OpError("Un borrado requiere deletedAt");
  if (isCurrencyCode(p.code)) throw new OpError("Ese código está reservado para una moneda integrada");

  // Los decimales no cambian una vez creada: los gastos históricos se redondearon con ellos.
  const [row] = await tx
    .insert(customCurrencies)
    .values({ userId, code: p.code, name: p.name, symbol: p.symbol, flag: p.flag, decimals: p.decimals, createdAt: p.createdAt, updatedAt: p.updatedAt, deletedAt: p.deletedAt })
    .onConflictDoUpdate({
      target: [customCurrencies.userId, customCurrencies.code],
      set: { name: p.name, symbol: p.symbol, flag: p.flag, updatedAt: p.updatedAt, deletedAt: p.deletedAt },
      setWhere: lww(customCurrencies.updatedAt, customCurrencies.deletedAt, p),
    })
    .returning({ updatedAt: customCurrencies.updatedAt });
  return applied(row);
}

async function applyBudget(tx: Tx, userId: string, op: Of<"budget">): Promise<Outcome> {
  const p = op.payload;
  if (op.entityId !== p.scope) throw new OpError("entityId no coincide con el payload");
  if (op.operation === "delete" && p.deletedAt === null) throw new OpError("Un borrado requiere deletedAt");

  // El presupuesto de una categoría se guarda bajo el id canónico (si la categoría se fusionó por nombre).
  let categoryId: string | null = null;
  let scope = "global";
  if (p.scope !== "global") {
    categoryId = await canonicalId(tx, userId, "category", p.scope);
    await requireCategory(tx, userId, categoryId);
    scope = categoryId;
  }

  const values = { categoryId, monthlyLimit: p.monthlyLimit, updatedAt: p.updatedAt, deletedAt: p.deletedAt };
  const [row] = await tx
    .insert(budgets)
    .values({ userId, scope, ...values })
    .onConflictDoUpdate({
      target: [budgets.userId, budgets.scope],
      set: values,
      setWhere: lww(budgets.updatedAt, budgets.deletedAt, p),
    })
    .returning({ updatedAt: budgets.updatedAt });
  return applied(row);
}

async function applyOne(tx: Tx, userId: string, op: SyncOp): Promise<Outcome> {
  // Idempotencia: el op_id se registra en la misma transacción que el efecto (si el efecto falla, se revierte).
  const logged = await tx
    .insert(syncQueue)
    .values({
      userId,
      opId: op.opId,
      entity: op.entity,
      entityId: op.entityId,
      operation: op.operation,
      payload: op.payload,
      syncStatus: "synced",
      createdAt: op.createdAt,
    })
    .onConflictDoNothing()
    .returning({ opId: syncQueue.opId });
  if (logged.length === 0) return { status: "duplicate" };

  switch (op.entity) {
    case "category":
      return applyCategory(tx, userId, op);
    case "subcategory":
      return applySubcategory(tx, userId, op);
    case "budget":
      return applyBudget(tx, userId, op);
    case "expense":
      return applyExpense(tx, userId, op);
    case "fx_rate":
      return applyFxRate(tx, userId, op);
    case "currency":
      return applyCurrency(tx, userId, op);
  }
}

// ---------- API ----------

/**
 * Aplica operaciones validadas. Orden estricto de FK (categoría -> subcategoría -> presupuesto -> cotización -> gasto),
 * y cronológico dentro de cada entidad. Cada operación tiene su propia transacción: una falla no frena al resto.
 * Devuelve un resultado por operación, en el orden original. Los fallos transitorios (red/DB) se propagan.
 */
export async function applySyncOps(db: SyncDb, userId: string, ops: readonly SyncOp[]): Promise<OpResult[]> {
  const order = ops
    .map((op, index) => ({ op, index }))
    .sort(
      (a, b) =>
        SYNC_ENTITY_RANK[a.op.entity] - SYNC_ENTITY_RANK[b.op.entity] ||
        (a.op.createdAt < b.op.createdAt ? -1 : a.op.createdAt > b.op.createdAt ? 1 : 0) ||
        a.index - b.index,
    );

  const results = new Array<OpResult>(ops.length);
  for (const { op, index } of order) {
    try {
      const outcome = await db.transaction((tx) => applyOne(tx, userId, op));
      results[index] = { opId: op.opId, ...outcome };
    } catch (error) {
      if (error instanceof OpError) {
        results[index] = { opId: op.opId, status: "error", error: error.message, ...(error.code ? { code: error.code } : {}) };
      } else if (pgCode(error)?.startsWith("23")) {
        // Violación de integridad (p. ej. nombre duplicado): permanente, reintentar no lo arregla.
        console.error("[sync] violación de integridad", op.opId, pgCode(error));
        results[index] = { opId: op.opId, status: "error", error: "Conflicto con datos existentes en el servidor" };
      } else {
        // Conexión caída, timeout, etc.: transitorio. Se propaga para responder 5xx y que el cliente reintente
        // (las operaciones ya confirmadas en este lote volverán como `duplicate`).
        throw error;
      }
    }
  }
  return results;
}

export type SyncHttpResult = { status: 200; body: SyncResponse } | { status: 400; body: { error: string } };

/** Valida el cuerpo crudo (sobre + cada operación por separado) y aplica las válidas. */
export async function processSyncBody(db: SyncDb, userId: string, raw: unknown): Promise<SyncHttpResult> {
  const envelope = syncRequestSchema.safeParse(raw);
  if (!envelope.success) return { status: 400, body: { error: "invalid_request" } };

  const valid: SyncOp[] = [];
  const invalid = new Map<number, OpResult>();
  envelope.data.ops.forEach((candidate, index) => {
    const probe = opIdProbe.safeParse(candidate);
    if (!probe.success) return void invalid.set(index, { opId: "", status: "error", error: "opId inválido" });
    const parsed = syncOpSchema.safeParse(candidate);
    if (parsed.success) valid.push(parsed.data);
    else invalid.set(index, { opId: probe.data.opId, status: "error", error: "Operación inválida: " + parsed.error.issues[0]?.message });
  });
  if ([...invalid.values()].some((r) => r.opId === "")) return { status: 400, body: { error: "invalid_request" } };

  const applyResults = await applySyncOps(db, userId, valid);
  let next = 0;
  const results = envelope.data.ops.map((_, index) => invalid.get(index) ?? applyResults[next++]!);
  return { status: 200, body: { results, quota: await getQuota(db, userId), serverTime: new Date().toISOString() } };
}
