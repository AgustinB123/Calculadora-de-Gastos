import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { checkSchema, type SchemaStatus } from "@/db/schema-check";

export const dynamic = "force-dynamic";

/**
 * GET /api/health        -> liveness (no toca la base).
 * GET /api/health?db=1   -> además ejecuta `select 1` contra Neon y verifica que las migraciones estén aplicadas.
 */
export async function GET(request: Request) {
  const checkDb = new URL(request.url).searchParams.get("db") === "1";
  const body: { ok: boolean; time: string; db?: "up" | "down" | "not_configured"; schema?: SchemaStatus } = {
    ok: true,
    time: new Date().toISOString(),
  };

  if (checkDb) {
    if (!process.env.DATABASE_URL) {
      body.db = "not_configured";
      body.ok = false;
    } else {
      try {
        const db = getDb();
        await db.execute(sql`select 1`);
        body.db = "up";
        const schema = await checkSchema(db);
        if (!schema.ok) {
          body.ok = false;
          console.error("[health] esquema incompleto:", schema.missingTables.join(", "), schema.problems.join(" | "));
        }
        // En producción no se exponen nombres de tablas a quien no esté autenticado: el detalle va a los logs.
        body.schema = process.env.NODE_ENV === "production" ? { ok: schema.ok, missingTables: [], problems: [] } : schema;
      } catch {
        body.db = "down";
        body.ok = false;
      }
    }
  }

  return Response.json(body, {
    status: body.ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
