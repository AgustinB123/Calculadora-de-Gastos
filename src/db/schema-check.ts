import { sql } from "drizzle-orm";
import { rowsOf, type AppDb } from "./types";

const EXPECTED_TABLES = ["categories", "subcategories", "expenses", "fx_rates", "sync_queue", "entity_aliases", "users", "sessions", "rate_limits", "budgets", "custom_currencies", "shared_expenses", "shared_shares", "payment_proofs"] as const;

export interface SchemaStatus {
  ok: boolean;
  missingTables: string[];
  problems: string[];
}

/** Verifica que las migraciones estén aplicadas (tablas esperadas y el tipo de `sync_queue.entity_id`). */
export async function checkSchema(db: AppDb): Promise<SchemaStatus> {
  const result = await db.execute(sql`
    select table_name, column_name, data_type
    from information_schema.columns
    where table_schema = current_schema()
      and table_name in (${sql.join(EXPECTED_TABLES.map((t) => sql`${t}`), sql`, `)})`);
  const columns = rowsOf(result);
  const present = new Set(columns.map((c) => String(c.table_name)));
  const missingTables = EXPECTED_TABLES.filter((t) => !present.has(t));
  const problems: string[] = [];
  const entityId = columns.find((c) => c.table_name === "sync_queue" && c.column_name === "entity_id");
  if (entityId && entityId.data_type !== "text") {
    problems.push(`sync_queue.entity_id es ${String(entityId.data_type)} (debería ser text): falta la migración 0001`);
  }
  if (!present.has("users") && present.has("entity_aliases")) {
    problems.push("faltan las cuentas de usuario: falta la migración 0003");
  }
  if (present.has("users") && !present.has("custom_currencies")) {
    problems.push("faltan monedas personalizadas, colores y gastos compartidos: falta la migración 0004");
  }
  if (present.has("shared_expenses") && !columns.some((c) => c.table_name === "shared_expenses" && c.column_name === "payment_currency")) {
    problems.push("faltan la moneda del alias, la aclaración y las cotizaciones de gastos compartidos: falta la migración 0005");
  }
  if (present.has("users") && !columns.some((c) => c.table_name === "users" && c.column_name === "role")) {
    problems.push("faltan los roles de usuario (cuenta admin): falta la migración 0006");
  }
  if (present.has("users") && !columns.some((c) => c.table_name === "users" && c.column_name === "first_name")) {
    problems.push("faltan nombre y apellido del perfil: falta la migración 0007");
  }
  if (missingTables.length > 0) problems.push(`faltan tablas: ${missingTables.join(", ")}`);
  return { ok: problems.length === 0, missingTables, problems };
}
