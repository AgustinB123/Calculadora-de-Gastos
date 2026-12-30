import { setQuotaState } from "./quota";
import { quotaSchema } from "@/sync/protocol";
import { clearOwner, getOwner, hasUnsyncedChanges, ownerConflict, setOwner, wipeLocalData } from "./account";

/** Estado de la sesión del servidor. `offline` = no se pudo consultar (se asume la cuenta recordada, la app local sigue andando). */
export type SessionState =
  | { status: "unknown" }
  | { status: "anonymous" }
  | { status: "offline"; email: string | null }
  | { status: "user"; email: string };

let state: SessionState = { status: "unknown" };
const listeners = new Set<() => void>();
const set = (next: SessionState) => {
  state = next;
  if (next.status === "anonymous") setQuotaState(null);
  listeners.forEach((l) => l());
};
export const getSession = () => state;
export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const post = (url: string, body?: unknown) =>
  fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });

export async function refreshSession(fetchImpl: typeof fetch = fetch): Promise<SessionState> {
  // Sin red ni se intenta: evita un error de red en consola y la app local sigue andando.
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    set({ status: "offline", email: getOwner() });
    return state;
  }
  try {
    const response = await fetchImpl("/api/auth/me", { credentials: "same-origin", cache: "no-store" });
    if (response.ok) {
      const body = (await response.json()) as { user?: { email?: string } | null; quota?: unknown };
      const email = body.user?.email;
      const quota = quotaSchema.safeParse(body.quota);
      setQuotaState(email && quota.success ? quota.data : null);
      set(email ? { status: "user", email } : { status: "anonymous" });
    } else if (response.status === 401) {
      set({ status: "anonymous" });
    } else {
      set({ status: "offline", email: getOwner() });
    }
  } catch {
    set({ status: "offline", email: getOwner() });
  }
  return state;
}

export type AuthMode = "login" | "register";
/** `conflict`: correo de la otra cuenta cuyos datos siguen en este dispositivo (con cambios sin enviar). */
export type AuthResult = { ok: true; claimedLegacy: boolean } | { ok: false; message: string; conflict?: string };

const MESSAGES: Record<string, string> = {
  invalid_credentials: "Correo o contraseña incorrectos.",
  invalid_input: "Revisá el correo y la contraseña.",
  email_taken: "Ya existe una cuenta con ese correo. Iniciá sesión.",
  rate_limited: "Demasiados intentos. Esperá unos minutos y probá de nuevo.",
  forbidden_origin: "Solicitud bloqueada por seguridad. Recargá la página.",
  not_configured: "El servidor todavía no está configurado para cuentas.",
  quota_exceeded: "Límite de gastos alcanzado.",
  weak_password: "La contraseña no es válida: usá entre 4 y 128 caracteres y que no sea igual al correo.",
  server_error: "Error del servidor al procesar la cuenta. Si persiste, puede faltar aplicar las migraciones de la base de datos.",
};

export async function authenticate(mode: AuthMode, email: string, password: string): Promise<AuthResult> {
  let response: Response;
  try {
    response = await post(`/api/auth/${mode}`, { email, password });
  } catch {
    return { ok: false, message: "Sin conexión: para iniciar sesión necesitás internet." };
  }
  const body = (await response.json().catch(() => ({}))) as { error?: string; user?: { email: string }; claimedLegacy?: boolean };
  if (!response.ok || !body.user) {
    return { ok: false, message: MESSAGES[body.error ?? ""] ?? "No se pudo completar la operación. Probá de nuevo." };
  }
  // Datos locales de otra cuenta. Si todo ya está en el servidor, se borran y se bajan los de esta cuenta;
  // si hay cambios sin enviar, no se pierde nada: se cierra la sesión recién abierta y se pide decidir.
  const conflict = ownerConflict(body.user.email);
  if (conflict) {
    if (await hasUnsyncedChanges().catch(() => true)) {
      await post("/api/auth/logout").catch(() => undefined);
      set({ status: "anonymous" });
      return {
        ok: false,
        conflict,
        message: `Este dispositivo tiene cambios sin sincronizar de otra cuenta (${conflict}). Volvé a entrar con esa cuenta para sincronizarlos o borrá los datos de este dispositivo.`,
      };
    }
    await wipeLocalData();
  }
  setOwner(body.user.email);
  set({ status: "user", email: body.user.email });
  return { ok: true, claimedLegacy: body.claimedLegacy === true };
}

export async function logout(): Promise<void> {
  await post("/api/auth/logout").catch(() => undefined);
  set({ status: "anonymous" });
}

/** Solo para pruebas. */
export function resetSessionForTests(): void {
  state = { status: "unknown" };
  clearOwner();
}
