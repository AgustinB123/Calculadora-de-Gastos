import { getProfile, updateProfile } from "@/auth/account";
import { accountHandle, accountRespond } from "@/auth/account-http";
import { json } from "@/auth/http";
import { readJson } from "@/security/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Perfil propio: correo, nombre y apellido. */
export async function GET(request: Request) {
  return accountHandle(request, { mutating: false }, async ({ db, userId }) => {
    const profile = await getProfile(db, userId);
    return profile ? json(profile) : json({ error: "not_found" }, 404);
  });
}

/** Cambia nombre y/o apellido. Body: { firstName?, lastName? }. */
export async function PATCH(request: Request) {
  return accountHandle(request, { mutating: true }, async ({ db, userId }) => {
    const body = await readJson(request, 2_000);
    if (!body.ok) return json({ error: body.error }, body.status);
    return accountRespond(await updateProfile(db, userId, body.value));
  });
}
