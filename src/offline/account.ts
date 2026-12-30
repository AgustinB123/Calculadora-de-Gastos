import { getLocalDb, type GastosDB } from "./db";

/**
 * Cuenta dueña de los datos locales de este dispositivo. Evita mezclar datos de dos cuentas:
 * si alguien inicia sesión con otro correo sobre datos ajenos, no se sincroniza nada hasta borrarlos.
 */
const OWNER_KEY = "gastos.owner";
const store = () => (typeof localStorage === "undefined" ? null : localStorage);

export const getOwner = (): string | null => store()?.getItem(OWNER_KEY) ?? null;
export const setOwner = (email: string): void => store()?.setItem(OWNER_KEY, email.toLowerCase());
export const clearOwner = (): void => store()?.removeItem(OWNER_KEY);

/** Borra todos los datos locales (gastos, categorías, cotizaciones, presupuestos y cola). Irreversible. */
export async function wipeLocalData(db: GastosDB = getLocalDb()): Promise<void> {
  await db.transaction("rw", [db.expenses, db.categories, db.subcategories, db.fx_rates, db.sync_queue, db.budgets], async () => {
    await Promise.all([db.expenses.clear(), db.categories.clear(), db.subcategories.clear(), db.fx_rates.clear(), db.sync_queue.clear(), db.budgets.clear()]);
  });
  clearOwner();
}

/** ¿Hay datos de otra cuenta en este dispositivo? (el dueño registrado difiere del que inicia sesión) */
export function ownerConflict(email: string): string | null {
  const owner = getOwner();
  return owner && owner !== email.toLowerCase() ? owner : null;
}

/** ¿Hay cambios locales que el servidor todavía no confirmó? (cola con pendientes o con error) */
export async function hasUnsyncedChanges(db: GastosDB = getLocalDb()): Promise<boolean> {
  return (await db.sync_queue.where("syncStatus").anyOf("pending", "error").count()) > 0;
}
