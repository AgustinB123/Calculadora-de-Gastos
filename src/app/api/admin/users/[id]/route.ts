import { adminHandle } from "@/admin/http";
import { deleteUser, updateUser, type AdminResult } from "@/admin/service";
import { json } from "@/auth/http";
import { readJson } from "@/security/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const respond = <T>(result: AdminResult<T>) => (result.ok ? json(result.value) : json({ error: result.error, ...(result.problem ? { problem: result.problem } : {}) }, result.status));

/** Cambia el nombre visible y/o resetea la contraseña (cierra las sesiones de esa cuenta). Body: { displayName?, password? }. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return adminHandle(request, { mutating: true }, async ({ db, admin, sessionId }) => {
    const body = await readJson(request, 5_000);
    if (!body.ok) return json({ error: body.error }, body.status);
    return respond(await updateUser(db, id, body.value, id === admin.id ? (sessionId ?? undefined) : undefined));
  });
}

/** Borra la cuenta y todo lo suyo. Body: { confirmEmail } con el correo exacto de la cuenta. No permite borrarse a sí mismo. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return adminHandle(request, { mutating: true }, async ({ db, admin }) => {
    const body = await readJson(request, 2_000);
    if (!body.ok) return json({ error: body.error }, body.status);
    return respond(await deleteUser(db, admin.id, id, body.value));
  });
}
