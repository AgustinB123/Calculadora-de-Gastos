/** Validaciones de la petición HTTP, independientes de la autenticación. */

export const MAX_JSON_BYTES = 1_000_000;

/** IP del cliente. En Vercel `x-forwarded-for` lo fija la plataforma (no se puede falsear desde afuera). */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
}

/**
 * Defensa CSRF/CSWSH para peticiones que modifican estado. La cookie ya es SameSite=Lax; esto es la segunda capa:
 * - Con cabecera `Origin`: debe ser exactamente el host al que se llamó.
 * - Sin `Origin`: solo se acepta si el navegador declara `Sec-Fetch-Site: same-origin|none`; fuera de producción
 *   se tolera la ausencia total (curl, tests), nunca en producción.
 */
export function isSameOrigin(request: Request, production: boolean): boolean {
  const host = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || request.headers.get("host");
  const origin = request.headers.get("origin");
  if (origin) {
    if (origin === "null" || !host) return false;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite) return fetchSite === "same-origin" || fetchSite === "none";
  return !production;
}

export const hasJsonContentType = (request: Request) =>
  (request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json");

export type BodyResult = { ok: true; value: unknown } | { ok: false; status: 400 | 413 | 415; error: string };

/** Lee el cuerpo con tope de tamaño real (no se fía de Content-Length) y lo parsea como JSON. */
export async function readJson(request: Request, maxBytes = MAX_JSON_BYTES): Promise<BodyResult> {
  if (!hasJsonContentType(request)) return { ok: false, status: 415, error: "unsupported_media_type" };
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > maxBytes) return { ok: false, status: 413, error: "payload_too_large" };

  const reader = request.body?.getReader();
  if (!reader) return { ok: false, status: 400, error: "invalid_json" };
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return { ok: false, status: 413, error: "payload_too_large" };
    }
    chunks.push(value);
  }
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { ok: false, status: 400, error: "invalid_json" };
  }
}

export type BytesResult = { ok: true; value: Uint8Array } | { ok: false; status: 413; error: string };

/** Lee un cuerpo binario con tope de tamaño real (corta apenas se excede, sin fiarse de Content-Length). */
export async function readBytes(request: Request, maxBytes: number): Promise<BytesResult> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > maxBytes) return { ok: false, status: 413, error: "payload_too_large" };
  const reader = request.body?.getReader();
  if (!reader) return { ok: true, value: new Uint8Array(0) };
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return { ok: false, status: 413, error: "payload_too_large" };
    }
    chunks.push(value);
  }
  return { ok: true, value: new Uint8Array(Buffer.concat(chunks)) };
}
