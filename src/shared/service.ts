import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import "@/domain/zod-setup";
import { LEGACY_USER_ID, paymentProofs, sharedExpenses, sharedShares, users } from "@/db/schema";
import type { AppDb } from "@/db/types";
import { CURRENCY_CODE_RE, MAX_AMOUNT, currencyInfo, divideCustom, divideEqually } from "@/domain";

/**
 * Gastos compartidos ("sesión de amigos"). Aislamiento: cada consulta parte del usuario de la sesión y solo devuelve
 * gastos que creó o partes que le deben cobrar/pagar. Un tercero recibe siempre "no encontrado" (nunca "prohibido"),
 * para no revelar qué ids existen.
 */

export const MAX_PARTICIPANTS = 20;
export const MAX_PROOF_BYTES = 2 * 1024 * 1024;
export const MIN_SEARCH_LENGTH = 3;
export const MAX_SEARCH_RESULTS = 10;

export type ServiceResult<T> = { ok: true; value: T } | { ok: false; status: 400 | 404 | 409 | 413 | 415; error: string };
const fail = (status: 400 | 404 | 409 | 413 | 415, error: string): { ok: false; status: 400 | 404 | 409 | 413 | 415; error: string } => ({ ok: false, status, error });

// ---------- Crear ----------

export const createSharedSchema = z
  .object({
    description: z.string().trim().min(1).max(120),
    totalAmount: z.number().positive().max(MAX_AMOUNT),
    currency: z.string().regex(CURRENCY_CODE_RE),
    paymentInfo: z.string().trim().min(1).max(200),
    mode: z.enum(["equal", "custom"]),
    /** Solo en partes iguales: el creador también paga una parte. */
    includeSelf: z.boolean().default(true),
    participants: z
      .array(z.object({ userId: z.uuid(), amount: z.number().positive().max(MAX_AMOUNT).optional() }))
      .min(1)
      .max(MAX_PARTICIPANTS),
  })
  .refine((v) => new Set(v.participants.map((p) => p.userId)).size === v.participants.length, { message: "Participante repetido" })
  .refine((v) => v.mode === "equal" || v.participants.every((p) => p.amount !== undefined), { message: "Falta el monto de un participante" });
export type CreateSharedInput = z.infer<typeof createSharedSchema>;

export async function createSharedExpense(db: AppDb, creatorId: string, raw: unknown): Promise<ServiceResult<{ id: string }>> {
  const parsed = createSharedSchema.safeParse(raw);
  if (!parsed.success) return fail(400, "invalid_input");
  const input = parsed.data;
  if (input.participants.some((p) => p.userId === creatorId || p.userId === LEGACY_USER_ID)) return fail(400, "invalid_participant");

  const found = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.id, input.participants.map((p) => p.userId)));
  if (found.length !== input.participants.length) return fail(400, "invalid_participant");

  const { decimals } = currencyInfo(input.currency);
  let shares: number[];
  try {
    shares =
      input.mode === "equal"
        ? divideEqually(input.totalAmount, input.participants.length, input.includeSelf, input.currency, decimals).shares
        : divideCustom(input.totalAmount, input.participants.map((p) => p.amount!), input.currency).shares;
  } catch {
    return fail(400, "invalid_split");
  }
  if (shares.some((s) => !(s > 0))) return fail(400, "invalid_split"); // p. ej. 0,01 entre muchos: alguna parte quedaría en 0

  const id = randomUUID();
  await db.transaction(async (tx) => {
    await tx.insert(sharedExpenses).values({
      id,
      creatorId,
      description: input.description,
      totalAmount: input.totalAmount,
      currency: input.currency,
      paymentInfo: input.paymentInfo,
    });
    await tx.insert(sharedShares).values(input.participants.map((p, i) => ({ id: randomUUID(), expenseId: id, debtorId: p.userId, amount: shares[i]! })));
  });
  return { ok: true, value: { id } };
}

// ---------- Listar ----------

export type ShareStatus = "pending" | "marked_paid" | "paid";

export interface CreatedShareView {
  shareId: string;
  debtorEmail: string;
  amount: number;
  status: ShareStatus;
  hasProof: boolean;
  markedPaidAt: string | null;
  confirmedAt: string | null;
}
export interface CreatedExpenseView {
  id: string;
  description: string;
  totalAmount: number;
  currency: string;
  paymentInfo: string;
  createdAt: string;
  shares: CreatedShareView[];
}
export interface OwedShareView {
  shareId: string;
  expenseId: string;
  creatorEmail: string;
  description: string;
  currency: string;
  amount: number;
  paymentInfo: string;
  status: ShareStatus;
  hasProof: boolean;
  createdAt: string;
}

/** `created`: gastos que pagué yo (me deben). `owed`: partes que yo debo a otros. */
export async function listShared(db: AppDb, userId: string): Promise<{ created: CreatedExpenseView[]; owed: OwedShareView[] }> {
  const mine = await db
    .select()
    .from(sharedExpenses)
    .where(eq(sharedExpenses.creatorId, userId))
    .orderBy(desc(sharedExpenses.createdAt))
    .limit(200);
  const mineIds = mine.map((e) => e.id);
  const debtorUsers = mineIds.length
    ? await db
        .select({
          shareId: sharedShares.id,
          expenseId: sharedShares.expenseId,
          email: users.email,
          amount: sharedShares.amount,
          status: sharedShares.status,
          markedPaidAt: sharedShares.markedPaidAt,
          confirmedAt: sharedShares.confirmedAt,
          proof: paymentProofs.shareId,
        })
        .from(sharedShares)
        .innerJoin(users, eq(users.id, sharedShares.debtorId))
        .leftJoin(paymentProofs, eq(paymentProofs.shareId, sharedShares.id))
        .where(inArray(sharedShares.expenseId, mineIds))
        .orderBy(sharedShares.createdAt)
    : [];

  const created: CreatedExpenseView[] = mine.map((e) => ({
    id: e.id,
    description: e.description,
    totalAmount: e.totalAmount,
    currency: e.currency,
    paymentInfo: e.paymentInfo,
    createdAt: e.createdAt,
    shares: debtorUsers
      .filter((s) => s.expenseId === e.id)
      .map((s) => ({
        shareId: s.shareId,
        debtorEmail: s.email,
        amount: s.amount,
        status: s.status as ShareStatus,
        hasProof: s.proof !== null,
        markedPaidAt: s.markedPaidAt,
        confirmedAt: s.confirmedAt,
      })),
  }));

  const owedRows = await db
    .select({
      shareId: sharedShares.id,
      expenseId: sharedExpenses.id,
      creatorEmail: users.email,
      description: sharedExpenses.description,
      currency: sharedExpenses.currency,
      amount: sharedShares.amount,
      paymentInfo: sharedExpenses.paymentInfo,
      status: sharedShares.status,
      createdAt: sharedShares.createdAt,
      proof: paymentProofs.shareId,
    })
    .from(sharedShares)
    .innerJoin(sharedExpenses, eq(sharedExpenses.id, sharedShares.expenseId))
    .innerJoin(users, eq(users.id, sharedExpenses.creatorId))
    .leftJoin(paymentProofs, eq(paymentProofs.shareId, sharedShares.id))
    .where(eq(sharedShares.debtorId, userId))
    .orderBy(desc(sharedShares.createdAt))
    .limit(200);
  const owed: OwedShareView[] = owedRows.map(({ proof, status, ...r }) => ({ ...r, status: status as ShareStatus, hasProof: proof !== null }));
  return { created, owed };
}

// ---------- Estados de pago ----------

export type ShareAction = "mark_paid" | "confirm" | "reject";
export const shareActionSchema = z.object({ action: z.enum(["mark_paid", "confirm", "reject"]) });

interface ShareParty {
  status: ShareStatus;
  debtorId: string;
  creatorId: string;
}

async function loadParty(db: AppDb, shareId: string, userId: string): Promise<ShareParty | null> {
  if (!z.uuid().safeParse(shareId).success) return null;
  const [row] = await db
    .select({ status: sharedShares.status, debtorId: sharedShares.debtorId, creatorId: sharedExpenses.creatorId })
    .from(sharedShares)
    .innerJoin(sharedExpenses, eq(sharedExpenses.id, sharedShares.expenseId))
    .where(and(eq(sharedShares.id, shareId), or(eq(sharedShares.debtorId, userId), eq(sharedExpenses.creatorId, userId))))
    .limit(1);
  return row ? { ...row, status: row.status as ShareStatus } : null;
}

/**
 * Máquina de estados (cada paso es un UPDATE condicional por estado: dos pedidos simultáneos no pueden saltarse pasos):
 *   pending --mark_paid (deudor)--> marked_paid --confirm (acreedor)--> paid
 *   marked_paid --reject (acreedor)--> pending (se descarta el comprobante)
 * Repetir una acción ya aplicada responde OK sin cambios (doble toque / reintento de red).
 */
export async function actOnShare(db: AppDb, userId: string, shareId: string, action: ShareAction): Promise<ServiceResult<{ status: ShareStatus }>> {
  const party = await loadParty(db, shareId, userId);
  if (!party) return fail(404, "not_found");
  const isDebtor = party.debtorId === userId;
  const isCreator = party.creatorId === userId;

  const move = async (from: ShareStatus, to: ShareStatus, set: Record<string, unknown>) => {
    const updated = await db
      .update(sharedShares)
      .set({ status: to, ...set })
      .where(and(eq(sharedShares.id, shareId), eq(sharedShares.status, from)))
      .returning({ status: sharedShares.status });
    return updated.length > 0;
  };

  if (action === "mark_paid") {
    if (!isDebtor) return fail(404, "not_found");
    if (party.status !== "pending") return party.status === "marked_paid" ? { ok: true, value: { status: "marked_paid" } } : fail(409, "invalid_state");
    if (!(await move("pending", "marked_paid", { markedPaidAt: sql`now()` }))) return fail(409, "invalid_state");
    return { ok: true, value: { status: "marked_paid" } };
  }
  if (!isCreator) return fail(404, "not_found");
  if (action === "confirm") {
    if (party.status === "paid") return { ok: true, value: { status: "paid" } };
    if (party.status !== "marked_paid") return fail(409, "invalid_state");
    if (!(await move("marked_paid", "paid", { confirmedAt: sql`now()` }))) return fail(409, "invalid_state");
    return { ok: true, value: { status: "paid" } };
  }
  // reject
  if (party.status === "pending") return { ok: true, value: { status: "pending" } };
  if (party.status !== "marked_paid") return fail(409, "invalid_state");
  await db.transaction(async (tx) => {
    await tx.update(sharedShares).set({ status: "pending", markedPaidAt: null }).where(and(eq(sharedShares.id, shareId), eq(sharedShares.status, "marked_paid")));
    await tx.delete(paymentProofs).where(eq(paymentProofs.shareId, shareId));
  });
  return { ok: true, value: { status: "pending" } };
}

/** El creador puede cancelar un gasto compartido mientras ninguna parte esté confirmada como pagada. */
export async function deleteSharedExpense(db: AppDb, userId: string, expenseId: string): Promise<ServiceResult<null>> {
  if (!z.uuid().safeParse(expenseId).success) return fail(404, "not_found");
  const [expense] = await db
    .select({ id: sharedExpenses.id })
    .from(sharedExpenses)
    .where(and(eq(sharedExpenses.id, expenseId), eq(sharedExpenses.creatorId, userId)))
    .limit(1);
  if (!expense) return fail(404, "not_found");
  const [paid] = await db
    .select({ id: sharedShares.id })
    .from(sharedShares)
    .where(and(eq(sharedShares.expenseId, expenseId), ne(sharedShares.status, "pending")))
    .limit(1);
  if (paid) return fail(409, "has_payments");
  await db.delete(sharedExpenses).where(eq(sharedExpenses.id, expenseId));
  return { ok: true, value: null };
}

// ---------- Comprobantes ----------

/** El tipo se decide por los bytes, no por lo que declare el cliente. */
export function sniffImage(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((b, i) => bytes[i] === b)) return "image/png";
  const ascii = (from: number, text: string) => [...text].every((c, i) => bytes[from + i] === c.charCodeAt(0));
  if (bytes.length >= 12 && ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  return null;
}

/** Solo el deudor sube el comprobante, mientras la parte no esté saldada. Reemplaza el anterior. */
export async function putProof(db: AppDb, userId: string, shareId: string, bytes: Uint8Array): Promise<ServiceResult<{ size: number }>> {
  const party = await loadParty(db, shareId, userId);
  if (!party || party.debtorId !== userId) return fail(404, "not_found");
  if (party.status === "paid") return fail(409, "invalid_state");
  if (bytes.byteLength === 0) return fail(400, "empty");
  if (bytes.byteLength > MAX_PROOF_BYTES) return fail(413, "payload_too_large");
  const mime = sniffImage(bytes);
  if (!mime) return fail(415, "unsupported_media_type");
  const data = Buffer.from(bytes);
  await db
    .insert(paymentProofs)
    .values({ shareId, mime, size: data.byteLength, data })
    .onConflictDoUpdate({ target: paymentProofs.shareId, set: { mime, size: data.byteLength, data, uploadedAt: sql`now()` } });
  return { ok: true, value: { size: data.byteLength } };
}

/** Lo ven el acreedor y el deudor de esa parte, nadie más. */
export async function getProof(db: AppDb, userId: string, shareId: string): Promise<ServiceResult<{ mime: string; data: Buffer }>> {
  if (!(await loadParty(db, shareId, userId))) return fail(404, "not_found");
  const [row] = await db.select({ mime: paymentProofs.mime, data: paymentProofs.data }).from(paymentProofs).where(eq(paymentProofs.shareId, shareId)).limit(1);
  return row ? { ok: true, value: row } : fail(404, "not_found");
}

// ---------- Buscar usuarios ----------

export interface FoundUser {
  id: string;
  email: string;
}

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Busca usuarios registrados por parte del correo. Para no exponer el padrón: mínimo 3 caracteres, máximo 10
 * resultados, nunca a uno mismo ni al usuario legacy (y el endpoint tiene límite de pedidos por usuario).
 */
export async function searchUsers(db: AppDb, userId: string, query: string): Promise<FoundUser[]> {
  const q = query.trim().toLowerCase();
  if (q.length < MIN_SEARCH_LENGTH || q.length > 100) return [];
  return db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(and(sql`${users.email} like ${"%" + escapeLike(q) + "%"} escape '\\'`, ne(users.id, userId), ne(users.id, LEGACY_USER_ID)))
    .orderBy(users.email)
    .limit(MAX_SEARCH_RESULTS);
}
