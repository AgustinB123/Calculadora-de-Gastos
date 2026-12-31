import { sql } from "drizzle-orm";
import {
  check,
  customType,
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

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array | string }>({
  dataType: () => "bytea",
  toDriver: (value) => value,
  fromDriver: (value) => (typeof value === "string" ? Buffer.from(value.replace(/^\\x/, ""), "hex") : Buffer.from(value)),
});

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "string", precision: 3 });
const money = (name: string) => numeric(name, { precision: 20, scale: 4, mode: "number" });
const rate = (name: string) => numeric(name, { precision: 20, scale: 8, mode: "number" });
const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
/** Código de moneda: 3 a 10 caracteres (letras mayúsculas y dígitos, empezando por letra). Cubre ISO-4217 y las personalizadas. */
const CURRENCY_FORMAT = sql.raw(`~ '^[A-Z][A-Z0-9]{2,9}$'`);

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
    /** `admin` solo se asigna por la siembra (`npm run db:migrate`); ninguna ruta pública lo concede. */
    role: text("role").$type<"user" | "admin">().notNull().default("user"),
    /** Nombre o etiqueta visible que puede poner un administrador. */
    displayName: text("display_name"),
    /** Nombre y apellido que ve la gente al buscar amigos. "-" = todavía sin completar (cuentas anteriores). */
    firstName: text("first_name").notNull().default("-"),
    lastName: text("last_name").notNull().default("-"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("users_email_uq").on(t.email),
    check("users_email_lower", sql`${t.email} = lower(${t.email})`),
    check("users_role_valid", sql`${t.role} in ('user', 'admin')`),
    check("users_first_name_len", sql`length(${t.firstName}) between 1 and 40`),
    check("users_last_name_len", sql`length(${t.lastName}) between 1 and 40`),
    check("users_display_name_len", sql`${t.displayName} is null or length(${t.displayName}) between 1 and 80`),
  ],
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
    /** `#rrggbb` pastel asignado automáticamente (null en categorías anteriores: el cliente deriva uno del id). */
    color: text("color"),
  },
  (t) => [
    check("categories_color_format", sql`${t.color} is null or ${t.color} ~ '^#[0-9a-fA-F]{6}$'`),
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

/** Monedas personalizadas del usuario ("Dólar físico"…). `deleted_at` = archivada: los gastos históricos siguen refiriéndola. */
export const customCurrencies = pgTable(
  "custom_currencies",
  {
    ...owner,
    code: text("code").notNull(),
    name: text("name").notNull(),
    symbol: text("symbol").notNull(),
    flag: text("flag").notNull(),
    decimals: integer("decimals").notNull().default(2),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.code] }),
    check("custom_currencies_code_format", sql`${t.code} ${CURRENCY_FORMAT}`),
    check("custom_currencies_decimals", sql`${t.decimals} between 0 and 4`),
    check("custom_currencies_name_not_blank", sql`length(btrim(${t.name})) > 0`),
  ],
);

// ---------- Gastos compartidos (módulo online "Sesión de amigos") ----------

/** Un gasto que `creator` pagó y reparte entre otros usuarios. Solo lo ven el creador y quienes tienen una parte. */
export const sharedExpenses = pgTable(
  "shared_expenses",
  {
    id: uuid("id").primaryKey(),
    creatorId: uuid("creator_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    description: text("description").notNull(),
    totalAmount: money("total_amount").notNull(),
    currency: text("currency").notNull(),
    /** Alias / CBU / dato de transferencia para que le paguen. */
    paymentInfo: text("payment_info").notNull(),
    /** Moneda en la que se cobra ese alias (puede diferir de la del gasto). */
    paymentCurrency: text("payment_currency").notNull(),
    /** Aclaración libre y breve ("transferir al cambio del día", "Banco X caja de ahorro USD"). */
    paymentNote: text("payment_note"),
    /** Cotizaciones de referencia del gasto: `{ USD: 1250 }` = 1 USD vale 1250 ARS (ARS es implícito = 1). Las edita el creador. */
    rates: jsonb("rates").$type<Record<string, number>>().notNull().default({}),
    spentAt: ts("spent_at").notNull().defaultNow(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    check("shared_expenses_currency_format", sql`${t.currency} ${CURRENCY_FORMAT}`),
    check("shared_expenses_total_positive", sql`${t.totalAmount} > 0`),
    check("shared_expenses_payment_currency_format", sql`${t.paymentCurrency} ${CURRENCY_FORMAT}`),
    check("shared_expenses_payment_note_len", sql`${t.paymentNote} is null or length(${t.paymentNote}) <= 200`),
    check("shared_expenses_rates_object", sql`jsonb_typeof(${t.rates}) = 'object'`),
    index("shared_expenses_creator_idx").on(t.creatorId, t.createdAt),
  ],
);

export const SHARE_STATUSES = ["pending", "marked_paid", "paid"] as const;

/** Parte que debe un participante. Estados: pending -> marked_paid (el deudor avisa) -> paid (el acreedor confirma). */
export const sharedShares = pgTable(
  "shared_shares",
  {
    id: uuid("id").primaryKey(),
    expenseId: uuid("expense_id")
      .notNull()
      .references(() => sharedExpenses.id, { onDelete: "cascade" }),
    debtorId: uuid("debtor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    amount: money("amount").notNull(),
    status: text("status").notNull().default("pending"),
    markedPaidAt: ts("marked_paid_at"),
    confirmedAt: ts("confirmed_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("shared_shares_expense_debtor_uq").on(t.expenseId, t.debtorId),
    check("shared_shares_amount_positive", sql`${t.amount} > 0`),
    check("shared_shares_status_valid", sql`${t.status} in (${inList(SHARE_STATUSES)})`),
    index("shared_shares_debtor_idx").on(t.debtorId, t.createdAt),
  ],
);

/** Comprobante de pago (imagen ya comprimida por el cliente) guardado en Postgres: sin servicio externo de archivos. */
export const paymentProofs = pgTable(
  "payment_proofs",
  {
    shareId: uuid("share_id")
      .primaryKey()
      .references(() => sharedShares.id, { onDelete: "cascade" }),
    mime: text("mime").notNull(),
    size: integer("size").notNull(),
    data: bytea("data").notNull(),
    uploadedAt: ts("uploaded_at").notNull().defaultNow(),
  },
  (t) => [
    check("payment_proofs_mime_valid", sql`${t.mime} in ('image/jpeg', 'image/png', 'image/webp')`),
    check("payment_proofs_size", sql`${t.size} between 1 and 2097152`),
  ],
);
