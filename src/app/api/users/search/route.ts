import { json } from "@/auth/http";
import { handle } from "@/shared/http";
import { searchUsers } from "@/shared/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Busca usuarios registrados para sumarlos a un gasto compartido (mínimo 3 caracteres, máx. 10 resultados). */
export async function GET(request: Request) {
  return handle(request, { mutating: false, scope: "user-search", rate: { limit: 30, window: 60 } }, async ({ db, userId }) => {
    const q = new URL(request.url).searchParams.get("q") ?? "";
    return json({ users: await searchUsers(db, userId, q) });
  });
}
