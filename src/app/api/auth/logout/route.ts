import { json, guard } from "@/auth/http";
import { clearedSessionCookie, destroySession, readCookie } from "@/auth/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const g = await guard(request, { mutating: true, requireUser: false });
  if (!g.ok) return g.response;
  try {
    const token = readCookie(request.headers.get("cookie"), g.config.cookieName);
    if (token) await destroySession(g.db, token).catch(() => undefined);
    return json({ ok: true }, 200, { "Set-Cookie": clearedSessionCookie(g.config) });
  } finally {
    await g.close();
  }
}
