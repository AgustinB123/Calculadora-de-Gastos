import { and, count, eq, isNull, sql } from "drizzle-orm";
import { expenses, users } from "@/db/schema";
import type { AppDb, AppTx } from "@/db/types";
import { expenseLimitFor, type Quota } from "@/domain";

/** Gastos activos del usuario (`deleted_at IS NULL`) y su tope según el correo de la cuenta. */
export async function getQuota(db: AppDb | AppTx, userId: string): Promise<Quota> {
  const [user] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  const [row] = await db
    .select({ n: count() })
    .from(expenses)
    .where(and(eq(expenses.userId, userId), isNull(expenses.deletedAt)));
  return { used: Number(row?.n ?? 0), limit: user ? expenseLimitFor(user.email) : expenseLimitFor("") };
}

/**
 * Serializa por usuario todo lo que puede sumar un gasto activo: dos lotes concurrentes del mismo usuario
 * no pueden contar el mismo cupo libre. El lock se libera solo al terminar la transacción.
 */
export async function lockUserQuota(tx: AppTx, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"quota:" + userId}, 0))`);
}
