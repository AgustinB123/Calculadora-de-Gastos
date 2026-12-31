import { handle, respond } from "@/shared/http";
import { deleteSharedExpense } from "@/shared/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return handle(request, { mutating: true }, async ({ db, userId }) => respond(await deleteSharedExpense(db, userId, id)));
}
