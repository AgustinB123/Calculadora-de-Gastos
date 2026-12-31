import { json } from "@/auth/http";
import { readJson } from "@/security/request";
import { handle, respond } from "@/shared/http";
import { createSharedExpense, listShared } from "@/shared/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Gastos que pagué yo (y quién me debe) y partes que yo debo. Solo lo propio. */
export async function GET(request: Request) {
  return handle(request, { mutating: false }, async ({ db, userId }) => json(await listShared(db, userId)));
}

/** Crea un gasto compartido; el creador es siempre el usuario de la sesión. */
export async function POST(request: Request) {
  return handle(request, { mutating: true }, async ({ db, userId }) => {
    const body = await readJson(request, 50_000);
    if (!body.ok) return json({ error: body.error }, body.status);
    return respond(await createSharedExpense(db, userId, body.value), 201);
  });
}
