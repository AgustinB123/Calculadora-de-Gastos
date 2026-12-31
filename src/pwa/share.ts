import { FREE_EXPENSE_LIMIT } from "@/domain";

export const SHARE_TITLE = "Calculadora de Gastos";

/** Solo el origen (https://dominio): nunca ruta, parámetros ni hash, para no filtrar nada de la sesión o de la pantalla actual. */
export function canonicalUrl(location: Pick<Location, "origin">): string {
  return location.origin;
}

export const shareBlurb = `Calculadora de gastos multimoneda que funciona sin conexión. Podés instalarla como app en el celular (PWA) desde el navegador. Las cuentas nuevas tienen un límite de ${FREE_EXPENSE_LIMIT} gastos activos.`;

/** Mensaje listo para pegar en WhatsApp o un SMS. */
export const shareMessage = (url: string) => `${SHARE_TITLE}: ${shareBlurb}\n${url}`;

export type ShareOutcome = "shared" | "copied" | "cancelled-copied" | "failed";

export interface ShareEnv {
  share?: (data: { title: string; text: string; url: string }) => Promise<void>;
  copy: (text: string) => Promise<boolean>;
}

/**
 * Menú nativo si existe; si no existe, falla o el usuario lo cancela, se copia el enlace.
 * `cancelled-copied`: el usuario cerró el menú (no es un error) y de todos modos queda el enlace copiado.
 */
export async function shareOrCopy(url: string, env: ShareEnv): Promise<ShareOutcome> {
  if (env.share) {
    try {
      await env.share({ title: SHARE_TITLE, text: shareBlurb, url });
      return "shared";
    } catch (error) {
      const cancelled = error instanceof DOMException && error.name === "AbortError";
      const copied = await env.copy(url);
      return copied ? (cancelled ? "cancelled-copied" : "copied") : "failed";
    }
  }
  return (await env.copy(url)) ? "copied" : "failed";
}

/** Portapapeles moderno; si no está (http, navegadores viejos) cae a `execCommand("copy")` con un textarea temporal. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // sigue al respaldo
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}
