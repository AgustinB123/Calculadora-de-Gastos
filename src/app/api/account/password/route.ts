import { changePassword } from "@/auth/account";
import { accountHandle, accountRespond } from "@/auth/account-http";
import { json } from "@/auth/http";
import { readJson } from "@/security/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Cambia la contraseña. Body: { currentPassword, newPassword }. Cierra las demás sesiones de la cuenta. */
export async function POST(request: Request) {
  return accountHandle(request, { mutating: true }, async ({ db, config, userId, sessionId }) => {
    const body = await readJson(request, 2_000);
    if (!body.ok) return json({ error: body.error }, body.status);
    return accountRespond(await changePassword(db, config, userId, body.value, sessionId));
  });
}
