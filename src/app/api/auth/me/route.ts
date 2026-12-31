import { json, guard } from "@/auth/http";
import { getQuota } from "@/sync/quota";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Estado de la sesión: `{user:{email}}` o `{user:null}` (200 en ambos casos: así no ensucia la consola ni las auditorías). */
export async function GET(request: Request) {
  const g = await guard(request, { mutating: false, requireUser: false });
  if (!g.ok) return g.response;
  try {
    return json(g.user ? { user: { email: g.user.email, role: g.user.role, displayName: g.user.displayName }, quota: await getQuota(g.db, g.user.id) } : { user: null });
  } finally {
    await g.close();
  }
}
