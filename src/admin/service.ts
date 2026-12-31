import { and, count, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { checkPasswordPolicy, hashPassword } from "@/auth/password";
import { budgets, categories, customCurrencies, entityAliases, expenses, fxRates, LEGACY_USER_ID, sessions, sharedExpenses, sharedShares, subcategories, syncQueue, users } from "@/db/schema";
import type { AppDb } from "@/db/types";

type FailStatus = 400 | 404 | 409;
export type AdminResult<T> = { ok: true; value: T } | { ok: false; status: FailStatus; error: string; problem?: string };
const fail = (status: FailStatus, error: string, problem?: string): { ok: false; status: FailStatus; error: string; problem?: string } => ({ ok: false, status, error, ...(problem ? { problem } : {}) });

export interface AdminUserView {
  id: string;
  email: string;
  displayName: string | null;
  role: "user" | "admin";
  activeExpenses: number;
  createdAt: string;
}

/** Todas las cuentas reales (no incluye al usuario técnico "legacy"), con sus gastos activos. */
export async function listUsers(db: AppDb): Promise<AdminUserView[]> {
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      createdAt: users.createdAt,
      activeExpenses: sql<number>`count(${expenses.id}) filter (where ${expenses.deletedAt} is null)`,
    })
    .from(users)
    .leftJoin(expenses, eq(expenses.userId, users.id))
    .where(ne(users.id, LEGACY_USER_ID))
    .groupBy(users.id)
    .orderBy(users.createdAt, users.email);
  return rows.map((r) => ({ ...r, activeExpenses: Number(r.activeExpenses), createdAt: new Date(r.createdAt).toISOString() }));
}

const updateSchema = z
  .object({
    /** Cadena vacía = quitar el nombre visible. */
    displayName: z.string().trim().max(80),
    password: z.string().max(1024),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Nada para actualizar" });

/**
 * Cambia el nombre visible y/o la contraseña de una cuenta. Al cambiar la contraseña se cierran TODAS las sesiones
 * de esa cuenta (salvo `keepSessionId`: la del propio admin cuando se cambia la suya, para no sacarlo del panel).
 */
export async function updateUser(db: AppDb, targetId: string, raw: unknown, keepSessionId?: string): Promise<AdminResult<{ id: string; sessionsRevoked: number }>> {
  if (!z.uuid().safeParse(targetId).success || targetId === LEGACY_USER_ID) return fail(404, "not_found");
  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) return fail(400, "invalid_input");
  const { displayName, password } = parsed.data;

  const [target] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, targetId)).limit(1);
  if (!target) return fail(404, "not_found");
  if (password !== undefined) {
    const problem = checkPasswordPolicy(password, target.email);
    if (problem) return fail(400, "weak_password", problem);
  }
  const passwordHash = password !== undefined ? await hashPassword(password) : undefined; // scrypt fuera de la transacción

  return db.transaction(async (tx) => {
    const patch: Partial<typeof users.$inferInsert> = {
      ...(displayName !== undefined && { displayName: displayName === "" ? null : displayName }),
      ...(passwordHash !== undefined && { passwordHash }),
    };
    const updated = await tx.update(users).set(patch).where(eq(users.id, targetId)).returning({ id: users.id });
    if (updated.length === 0) return fail(404, "not_found"); // la borraron en paralelo
    let sessionsRevoked = 0;
    if (passwordHash !== undefined) {
      const gone = await tx
        .delete(sessions)
        .where(keepSessionId ? and(eq(sessions.userId, targetId), ne(sessions.id, keepSessionId)) : eq(sessions.userId, targetId))
        .returning({ id: sessions.id });
      sessionsRevoked = gone.length;
    }
    return { ok: true as const, value: { id: targetId, sessionsRevoked } };
  });
}

export interface DeleteSummary {
  id: string;
  expensesDeleted: number;
  sharedExpensesDeleted: number;
  sharesRemoved: number;
}

/**
 * Borra una cuenta y TODO lo suyo, en una sola transacción (o se borra completo o no se toca nada):
 *  - sesiones, categorías, gastos, cotizaciones, presupuestos, monedas, cola de sync y alias;
 *  - los gastos compartidos que creó (con sus partes y comprobantes);
 *  - sus partes como deudor en gastos de otras personas. Si un gasto ajeno se queda sin ninguna parte, también se borra;
 *    las demás partes de ese gasto (de otros deudores) no se tocan.
 * Protecciones: no se puede borrar la propia cuenta ni al usuario técnico, y hay que confirmar escribiendo el correo exacto.
 */
export async function deleteUser(db: AppDb, actorId: string, targetId: string, raw: unknown): Promise<AdminResult<DeleteSummary>> {
  if (!z.uuid().safeParse(targetId).success || targetId === LEGACY_USER_ID) return fail(404, "not_found");
  if (targetId === actorId) return fail(409, "cannot_delete_self");
  const parsed = z.object({ confirmEmail: z.string().trim().toLowerCase() }).safeParse(raw);
  if (!parsed.success) return fail(400, "invalid_input");

  return db.transaction(async (tx) => {
    const [target] = await tx.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, targetId)).for("update").limit(1);
    if (!target) return fail(404, "not_found");
    if (parsed.data.confirmEmail !== target.email) return fail(400, "confirmation_mismatch");

    // Gastos ajenos donde esta cuenta era deudora: se revisan después de quitar sus partes.
    const theirs = await tx
      .select({ expenseId: sharedShares.expenseId })
      .from(sharedShares)
      .innerJoin(sharedExpenses, eq(sharedExpenses.id, sharedShares.expenseId))
      .where(and(eq(sharedShares.debtorId, targetId), ne(sharedExpenses.creatorId, targetId)));
    const sharesRemoved = (await tx.delete(sharedShares).where(eq(sharedShares.debtorId, targetId)).returning({ id: sharedShares.id })).length;
    const created = await tx.delete(sharedExpenses).where(eq(sharedExpenses.creatorId, targetId)).returning({ id: sharedExpenses.id }); // arrastra partes y comprobantes
    let orphans = 0;
    const touched = [...new Set(theirs.map((t) => t.expenseId))];
    if (touched.length > 0) {
      const alive = await tx.select({ id: sharedShares.expenseId }).from(sharedShares).where(inArray(sharedShares.expenseId, touched));
      const withShares = new Set(alive.map((a) => a.id));
      const empty = touched.filter((id) => !withShares.has(id));
      if (empty.length > 0) orphans = (await tx.delete(sharedExpenses).where(inArray(sharedExpenses.id, empty)).returning({ id: sharedExpenses.id })).length;
    }

    // Datos propios, en orden de dependencias (las claves a categorías son RESTRICT).
    const gone = await tx.delete(expenses).where(eq(expenses.userId, targetId)).returning({ id: expenses.id });
    for (const table of [budgets, subcategories, categories, fxRates, syncQueue, entityAliases, customCurrencies] as const) {
      await tx.delete(table).where(eq(table.userId, targetId));
    }
    await tx.delete(sessions).where(eq(sessions.userId, targetId));
    await tx.delete(users).where(eq(users.id, targetId));
    return { ok: true as const, value: { id: targetId, expensesDeleted: gone.length, sharedExpensesDeleted: created.length + orphans, sharesRemoved } };
  });
}

/** Cuenta de gastos activos de una cuenta (para mostrar en la confirmación de borrado). */
export async function activeExpenseCount(db: AppDb, userId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(expenses).where(and(eq(expenses.userId, userId), isNull(expenses.deletedAt)));
  return Number(row?.n ?? 0);
}
