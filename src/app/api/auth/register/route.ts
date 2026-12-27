import { json, guard } from "@/auth/http";
import { respond } from "@/auth/respond";
import { register } from "@/auth/service";
import { readJson } from "@/security/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  const g = await guard(request, { mutating: true, requireUser: false });
  if (!g.ok) return g.response;
  try {
    const body = await readJson(request, 10_000);
    if (!body.ok) return json({ error: body.error }, body.status);
    return respond(g.config, await register(g.db, g.config, body.value, g.ip));
  } catch (error) {
    console.error("[auth] register falló:", error instanceof Error ? error.message : error);
    return json({ error: "server_error" }, 500);
  } finally {
    await g.close();
  }
}
