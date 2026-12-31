import { z } from "zod";
import "@/domain/zod-setup";
import { COLOR_RE, CURRENCY_CODE_RE, MAX_AMOUNT, MAX_BASE_AMOUNT, MAX_RATE, MIN_RATE, SYNC_OPERATIONS } from "@/domain";
import { toIsoTimestamp } from "./timestamps";

/** Contrato compartido cliente/servidor de POST /api/sync. */
export const MAX_OPS_PER_BATCH = 50;

const timestamp = z.string().transform((value, ctx) => {
  const iso = toIsoTimestamp(value);
  if (iso === null) {
    ctx.addIssue({ code: "custom", message: "timestamp inválido" });
    return z.NEVER;
  }
  return iso;
});
const id = z.uuid();
const name = z.string().trim().min(1).max(100);
const currency = z.string().regex(CURRENCY_CODE_RE, "código de moneda inválido");

const syncable = { id, createdAt: timestamp, updatedAt: timestamp, deletedAt: timestamp.nullable() };

const color = z.string().regex(COLOR_RE, "color inválido").nullish();
export const categoryPayload = z.object({ ...syncable, name, color });
export const currencyPayload = z.object({
  code: currency,
  name: z.string().trim().min(1).max(40),
  symbol: z.string().trim().min(1).max(6),
  flag: z.string().trim().min(1).max(16),
  decimals: z.number().int().min(0).max(4),
  createdAt: timestamp,
  updatedAt: timestamp,
  deletedAt: timestamp.nullable(),
});
export const subcategoryPayload = z.object({ ...syncable, categoryId: id, name });
export const expensePayload = z.object({
  ...syncable,
  description: z.string().trim().min(1).max(300),
  categoryId: id,
  subcategoryId: id.nullable(),
  currency,
  amount: z.number().nonnegative().max(MAX_AMOUNT),
  fxToBaseSnapshot: z.number().min(MIN_RATE).max(MAX_RATE),
  baseAmountSnapshot: z.number().nonnegative().max(MAX_BASE_AMOUNT),
  spentAt: timestamp,
});
export const fxRatePayload = z.object({
  currency,
  rateToBase: z.number().min(MIN_RATE).max(MAX_RATE),
  updatedAt: timestamp,
});

export const budgetPayload = z.object({
  /** "global" o el id de la categoría. */
  scope: z.union([z.literal("global"), id]),
  monthlyLimit: z.number().positive().max(MAX_BASE_AMOUNT),
  updatedAt: timestamp,
  deletedAt: timestamp.nullable(),
});

const opBase = {
  opId: id,
  operation: z.enum(SYNC_OPERATIONS),
  entityId: z.string().min(1).max(64),
  createdAt: timestamp,
};

export const syncOpSchema = z.discriminatedUnion("entity", [
  z.object({ ...opBase, entity: z.literal("category"), payload: categoryPayload }),
  z.object({ ...opBase, entity: z.literal("subcategory"), payload: subcategoryPayload }),
  z.object({ ...opBase, entity: z.literal("budget"), payload: budgetPayload }),
  z.object({ ...opBase, entity: z.literal("expense"), payload: expensePayload }),
  z.object({ ...opBase, entity: z.literal("fx_rate"), payload: fxRatePayload }),
  z.object({ ...opBase, entity: z.literal("currency"), payload: currencyPayload }),
]);
export type SyncOp = z.infer<typeof syncOpSchema>;

/** Se valida solo el sobre; cada operación se valida aparte para que una mala no bloquee el lote. */
export const syncRequestSchema = z.object({ ops: z.array(z.unknown()).min(1).max(MAX_OPS_PER_BATCH) });
export const opIdProbe = z.object({ opId: id });

export const OP_STATUSES = ["applied", "stale", "duplicate", "merged", "error"] as const;
export type OpStatus = (typeof OP_STATUSES)[number];

export const opResultSchema = z.object({
  opId: z.string(),
  status: z.enum(OP_STATUSES),
  /** Con `merged`: id que quedó como canónico en el servidor. */
  canonicalId: z.string().optional(),
  serverUpdatedAt: z.string().optional(),
  error: z.string().optional(),
  /** Motivo estructurado de un `error` (hoy solo el cupo de gastos). */
  code: z.literal("quota_exceeded").optional(),
});
export type OpResult = z.infer<typeof opResultSchema>;

export const quotaSchema = z.object({ used: z.number().int().nonnegative(), limit: z.number().int().positive().nullable() });
export const syncResponseSchema = z.object({ results: z.array(opResultSchema), quota: quotaSchema.optional(), serverTime: z.string() });
export type SyncResponse = z.infer<typeof syncResponseSchema>;

// ---------- Pull (GET /api/sync) ----------

/**
 * Descarga de los datos del usuario. Cada fila usa el mismo formato que su operación de subida (`*Payload`).
 * Las filas se validan una por una en el cliente (una fila rara no debe impedir recuperar el resto), por eso aquí son `unknown`.
 * Incluye tombstones (`deletedAt != null`) para que un borrado hecho en otro dispositivo también llegue.
 */
export const pullResponseSchema = z.object({
  categories: z.array(z.unknown()),
  customCurrencies: z.array(z.unknown()),
  subcategories: z.array(z.unknown()),
  expenses: z.array(z.unknown()),
  fxRates: z.array(z.unknown()),
  budgets: z.array(z.unknown()),
  /** Hay más gastos: repetir con `since=nextSince`. */
  hasMore: z.boolean(),
  nextSince: z.string().nullable(),
  quota: quotaSchema,
  serverTime: z.string(),
});
export type PullResponse = z.infer<typeof pullResponseSchema>;
