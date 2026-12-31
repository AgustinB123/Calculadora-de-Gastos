import { json } from "@/auth/http";
import { readBytes } from "@/security/request";
import { handle, respond } from "@/shared/http";
import { getProof, MAX_PROOF_BYTES, putProof } from "@/shared/service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

/** Imagen del comprobante: solo acreedor y deudor. Se sirve como imagen inerte (sin sniffing, sin caché compartida). */
export async function GET(request: Request, { params }: { params: Promise<{ shareId: string }> }) {
  const { shareId } = await params;
  return handle(request, { mutating: false, scope: "proof" }, async ({ db, userId }) => {
    const result = await getProof(db, userId, shareId);
    if (!result.ok) return respond(result);
    return new Response(new Uint8Array(result.value.data), {
      headers: {
        "Content-Type": result.value.mime,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": "inline",
      },
    });
  });
}

/** Cuerpo = bytes de la imagen (JPEG/PNG/WebP, máx. 2 MB; el cliente la comprime antes). El tipo real se detecta por los bytes. */
export async function PUT(request: Request, { params }: { params: Promise<{ shareId: string }> }) {
  const { shareId } = await params;
  return handle(request, { mutating: true, scope: "proof", rate: { limit: 20, window: 60 } }, async ({ db, userId }) => {
    const bytes = await readBytes(request, MAX_PROOF_BYTES);
    if (!bytes.ok) return json({ error: bytes.error }, bytes.status);
    return respond(await putProof(db, userId, shareId, bytes.value));
  });
}
