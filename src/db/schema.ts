import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
// Imports relativos: drizzle-kit no resuelve el alias "@/".
import { SYNC_ENTITIES, SYNC_OPERATIONS, SYNC_STATUSES } from "../domain/types";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string", precision: 3 });
const money = (name: string) => numeric(name, { precision: 20, scale: 4, mode: "number" });
const rate = (name: string) => numeric(name, { precision: 20, scale: 8, mode: "number" });
const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
/** Código ISO-4217 en mayúsculas. La lista cerrada vive en el dominio; la DB solo valida el formato (extensible). */
const CURRENCY_FORMAT = sql.raw(`~ '^[A-Z]{3}$'`);

/** Usuario "legacy": dueño provisorio de los datos creados antes de existir las cuentas (lo reclama el primer registro). */
export const LEGACY_USER_ID = "00000000-0000-0000-0000-000000000000";

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    /** Siempre en minúsculas. */
    email: text("email").notNull(),
    /** `scrypt$N$r$p$salt$hash`. El usuario legacy tiene "!" (no es un hash válido: nunca puede iniciar sesión). */
    passwordHash: text("password_hash").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_email_uq").on(t.email), check("users_email_lower", sql`${t.email} = lower(${t.email})`)],
);

/** `id` es el SHA-256 del token de sesión: un volcado de la base no permite secuestrar sesiones. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);

/** Contadores de ventana fija para limitar intentos (compartidos entre instancias serverless). */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: ts("window_start").notNull().defaultNow(),
  count: integer("count").notNull().default(0),
});

/** Dueño de cada fila: aislamiento por usuario (toda consulta del servidor filtra por esta columna). */
const owner = {
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
};

/** Las columnas coinciden 1:1 con `Syncable` en src/offline/types.ts (IDs generados en el cliente). */
const syncable = {
  id: uuid("id").primaryKey(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  deletedAt: ts("deleted_at"),
};

export const categories = pgTable(
  "categories",
  {
    ...syncable,
    ...owner,
    name: text("name").notNull(),
  },
  (t) => [
    check("categories_name_not_blank", sql`length(btrim(${t.name})) > 0`),
    uniqueIndex("categories_name_active_uq").on(t.userId, sql`lower(${t.name})`).where(sql`${t.deletedAt} is null`),
  ],
);

export const subcategories = pgTable(
  "subcategories",
  {
    ...syncable,
    ...owner,
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
  },
  (t) => [
    check("subcategories_name_not_blank", sql`length(btrim(${t.name})) > 0`),
    uniqueIndex("subcategories_category_name_active_uq")
      .on(t.userId, t.categoryId, sql`lower(${t.name})`)
      .where(sql`${t.deletedAt} is null`),
  ],
);

export const expenses = pgTable(
  "expenses",
  {
    ...syncable,
    ...owner,
    description: text("description").notNull(),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => categories.id, { onDelete: "restrict" }),
    subcategoryId: uuid("subcategory_id").references(() => subcategories.id, { onDelete: "restrict" }),
    currency: text("currency").notNull(),
    amount: money("amount").notNull(),
    /** Snapshot inmutable de la cotización al registrar el gasto. */
    fxToBaseSnapshot: rate("fx_to_base_snapshot").notNull(),
    baseAmountSnapshot: money("base_amount_snapshot").notNull(),
    spentAt: ts("spent_at").notNull(),
  },
  (t) => [
    check("expenses_currency_format", sql`${t.currency} ${CURRENCY_FORMAT}`),
    check("expenses_amount_non_negative", sql`${t.amount} >= 0`),
    check("expenses_fx_positive", sql`${t.fxToBaseSnapshot} > 0`),
    check("expenses_base_amount_non_negative", sql`${t.baseAmountSnapshot} >= 0`),
    index("expenses_user_spent_at_idx").on(t.userId, t.spentAt),
    index("expenses_category_idx").on(t.categoryId),
    index("expenses_user_updated_at_idx").on(t.userId, t.updatedAt),
  ],
);

/** Última cotización por moneda (la base ARS no se almacena: vale 1). */
export const fxRates = pgTable(
  "fx_rates",
  {
    ...owner,
    currency: text("currency").notNull(),
    rateToBase: rate("rate_to_base").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.currency] }),
    check("fx_rates_currency_format", sql`${t.currency} ${CURRENCY_FORMAT}`),
    check("fx_rates_rate_positive", sql`${t.rateToBase} > 0`),
  ],
);

/** Bitácora de operaciones recibidas: `op_id` garantiza idempotencia en /api/sync (Fase 5). */
export const syncQueue = pgTable(
  "sync_queue",
  {
    ...owner,
    opId: uuid("op_id").notNull(),
    entity: text("entity").notNull(),
    /** uuid para entidades con id propio; código de moneda para `fx_rate`. */
    entityId: text("entity_id").notNull(),
    operation: text("operation").notNull(),
    payload: jsonb("payload").notNull(),
    syncStatus: text("sync_status").notNull().default("pending"),
    retryCount: integer("retry_count").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastError: text("last_error"),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.opId] }),
    check("sync_queue_entity_valid", sql`${t.entity} in (${inList(SYNC_ENTITIES)})`),
    check("sync_queue_operation_valid", sql`${t.operation} in (${inList(SYNC_OPERATIONS)})`),
    check("sync_queue_status_valid", sql`${t.syncStatus} in (${inList(SYNC_STATUSES)})`),
    check("sync_queue_retry_non_negative", sql`${t.retryCount} >= 0`),
    index("sync_queue_status_idx").on(t.syncStatus, t.createdAt),
    index("sync_queue_entity_idx").on(t.userId, t.entity, t.entityId),
  ],
);

/**
 * Fusión por nombre: cuando dos dispositivos crean la misma categoría/subcategoría offline,
 * el servidor conserva una (canónica) y registra el id descartado como alias para remapear referencias.
 */
export const entityAliases = pgTable(
  "entity_aliases",
  {
    ...owner,
    entity: text("entity").notNull(),
    aliasId: uuid("alias_id").notNull(),
    canonicalId: uuid("canonical_id").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.entity, t.aliasId] }),
    check("entity_aliases_entity_valid", sql`${t.entity} in ('category', 'subcategory')`),
    check("entity_aliases_not_self", sql`${t.aliasId} <> ${t.canonicalId}`),
  ],
);

/** Presupuesto mensual recurrente en ARS. `scope` = "global" o el id de la categoría (canónico). */
export const budgets = pgTable(
  "budgets",
  {
    ...owner,
    scope: text("scope").notNull(),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "restrict" }),
    monthlyLimit: money("monthly_limit").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.scope] }),
    check("budgets_limit_positive", sql`${t.monthlyLimit} > 0`),
    check("budgets_scope_matches", sql`(${t.categoryId} is null and ${t.scope} = 'global') or ${t.scope} = ${t.categoryId}::text`),
  ],
);
