import { json } from "@/auth/http";
import { readJson } from "@/security/request";
import { handle, respond } from "@/shared/http";
import { actOnShare, shareActionSchema } from "@/shared/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** `{action: "mark_paid" | "confirm" | "reject"}`: el servicio valida quién puede hacer qué. */
export async function POST(request: Request, { params }: { params: Promise<{ shareId: string }> }) {
  const { shareId } = await params;
  return handle(request, { mutating: true }, async ({ db, userId }) => {
    const body = await readJson(request, 1_000);
    if (!body.ok) return json({ error: body.error }, body.status);
    const parsed = shareActionSchema.safeParse(body.value);
    if (!parsed.success) return json({ error: "invalid_input" }, 400);
    return respond(await actOnShare(db, userId, shareId, parsed.data.action));
  });
}
