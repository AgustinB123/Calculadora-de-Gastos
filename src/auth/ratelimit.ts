import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import { rowsOf, type AppDb } from "@/db/types";

export interface RateLimitResult {
  allowed: boolean;
  /** Segundos hasta que se libera la ventana (para `Retry-After`). */
  retryAfter: number;
  count: number;
}

/** Clave opaca: el limitador no guarda IPs ni correos en claro. */
export function limiterKey(secret: string, scope: string, value: string): string {
  return `${scope}:${createHmac("sha256", secret).update(value).digest("hex").slice(0, 32)}`;
}

/**
 * Ventana fija en Postgres (compartida entre todas las instancias serverless; un contador en memoria no sirve en Vercel).
 * Una sola sentencia atómica: cuenta el intento y reinicia la ventana si venció.
 */
export async function rateLimit(db: AppDb, key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
  const result = await db.execute(sql`
    insert into rate_limits (key, window_start, count) values (${key}, now(), 1)
    on conflict (key) do update set
      count = case when rate_limits.window_start <= now() - make_interval(secs => ${windowSeconds}::double precision) then 1 else rate_limits.count + 1 end,
      window_start = case when rate_limits.window_start <= now() - make_interval(secs => ${windowSeconds}::double precision) then now() else rate_limits.window_start end
    returning count, extract(epoch from (window_start + make_interval(secs => ${windowSeconds}::double precision) - now())) as retry_after`);
  const row = rowsOf(result)[0];
  const count = Number(row?.count ?? 1);
  return { allowed: count <= limit, count, retryAfter: Math.max(1, Math.ceil(Number(row?.retry_after ?? windowSeconds))) };
}
