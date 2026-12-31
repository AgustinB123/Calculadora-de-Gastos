import { json } from "@/auth/http";
import { readJson } from "@/security/request";
import { handle, respond } from "@/shared/http";
import { deleteSharedExpense, updateSharedExpense } from "@/shared/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(request, { mutating: true }, async ({ db, userId }) => respond(await deleteSharedExpense(db, userId, id)));
}

/** Edita alias, moneda del alias, aclaración y cotizaciones. Solo el creador; el servicio valida el resto. */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(request, { mutating: true }, async ({ db, userId }) => {
    const body = await readJson(request, 20_000);
    if (!body.ok) return json({ error: body.error }, body.status);
    return respond(await updateSharedExpense(db, userId, id, body.value));
  });
}
