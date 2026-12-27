import { neon, Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { drizzle as drizzlePool } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";

/** Conexión perezosa: importar este módulo no exige DATABASE_URL (el build de Vercel no la necesita). */
export function getDb() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL no está definida (ver .env.example).");
  }
  return drizzle(neon(url), { schema });
}

export type Database = ReturnType<typeof getDb>;

/**
 * Conexión WebSocket con soporte de transacciones (el driver HTTP no las tiene). Usa `WebSocket` global (Node >= 22).
 * Un Pool por request: hay que llamar a `close()` al terminar.
 */
export function createSyncDb() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL no está definida (ver .env.example).");
  }
  const pool = new Pool({ connectionString: url });
  return { db: drizzlePool({ client: pool, schema }), close: () => pool.end() };
}
