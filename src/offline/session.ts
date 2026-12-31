import { setQuotaState } from "./quota";
import { quotaSchema } from "@/sync/protocol";
import { clearOwner, getOwner, hasUnsyncedChanges, ownerConflict, setOwner, wipeLocalData } from "./account";

/**
 * Estado de la sesión del servidor.
 *  - `restoring`: arranque rápido. Hay una sesión recordada en este dispositivo: se entra directo a la app y se valida
 *    `/api/auth/me` en segundo plano (si responde 401 pasa a `anonymous`).
 *  - `offline`: no se pudo consultar; se asume la cuenta recordada y la app local sigue andando.
 */
export type SessionState =
  | { status: "unknown" }
  | { status: "anonymous" }
  | { status: "restoring"; email: string }
  | { status: "offline"; email: string | null }
  | { status: "user"; email: string; role?: "user" | "admin" };

/** Última sesión válida vista en este dispositivo (solo el correo y el cupo; nunca credenciales: la cookie es HttpOnly). */
const SESSION_KEY = "gastos.session";
const QUOTA_KEY = "gastos.quota";
const store = () => (typeof localStorage === "undefined" ? null : localStorage);
export const getCachedSession = (): string | null => store()?.getItem(SESSION_KEY) ?? null;
const cacheSession = (email: string | null): void => {
  if (email) store()?.setItem(SESSION_KEY, email);
  else {
    store()?.removeItem(SESSION_KEY);
    store()?.removeItem(QUOTA_KEY);
  }
};

function readCachedQuota() {
  try {
    const parsed = quotaSchema.safeParse(JSON.parse(store()?.getItem(QUOTA_KEY) ?? "null"));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

let state: SessionState = { status: "unknown" };
let restored = false;
const listeners = new Set<() => void>();
const set = (next: SessionState) => {
  state = next;
  restored = true;
  if (next.status === "anonymous") {
    setQuotaState(null);
    cacheSession(null);
  } else if (next.status === "user") cacheSession(next.email);
  listeners.forEach((l) => l());
};

/** Snapshot del cliente: la primera vez, si hay sesión recordada, arranca en `restoring` sin esperar a la red. */
export function getSession(): SessionState {
  if (!restored && state.status === "unknown" && store() !== null) {
    restored = true;
    const email = getCachedSession();
    if (email) {
      state = { status: "restoring", email };
      setQuotaState(readCachedQuota());
    }
  }
  return state;
}
const SERVER_SESSION: SessionState = { status: "unknown" };
export const getServerSession = (): SessionState => SERVER_SESSION;
export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const post = (url: string, body?: unknown) =>
  fetch(url, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });

export async function refreshSession(fetchImpl: typeof fetch = fetch): Promise<SessionState> {
  // Sin red ni se intenta: evita un error de red en consola y la app local sigue andando.
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    set({ status: "offline", email: getCachedSession() });
    return state;
  }
  try {
    const response = await fetchImpl("/api/auth/me", { credentials: "same-origin", cache: "no-store" });
    if (response.ok) {
      const body = (await response.json()) as { user?: { email?: string; role?: string } | null; quota?: unknown };
      const email = body.user?.email;
      const quota = quotaSchema.safeParse(body.quota);
      setQuotaState(email && quota.success ? quota.data : null);
      if (email && quota.success) store()?.setItem(QUOTA_KEY, JSON.stringify(quota.data));
      // Misma sesión (misma cookie) con otro correo: lo cambiaron desde otro dispositivo. Se acompaña el dueño local.
      const previous = getCachedSession();
      if (email && previous && previous !== email && getOwner() === previous.toLowerCase()) setOwner(email);
      set(email ? { status: "user", email, role: body.user?.role === "admin" ? "admin" : "user" } : { status: "anonymous" });
    } else if (response.status === 401) {
      set({ status: "anonymous" });
    } else {
      set({ status: "offline", email: getCachedSession() });
    }
  } catch {
    set({ status: "offline", email: getCachedSession() });
  }
  return state;
}

/** El correo de esta misma sesión cambió (acá o desde otro dispositivo): se actualiza el dueño local para no tomarlo por otra cuenta. */
export function applyEmailChange(newEmail: string): void {
  setOwner(newEmail);
  if (state.status === "user") set({ ...state, email: newEmail });
  else cacheSession(newEmail);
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
  const body = (await response.json().catch(() => ({}))) as { error?: string; user?: { email: string; role?: string }; claimedLegacy?: boolean };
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
  set({ status: "user", email: body.user.email, role: body.user.role === "admin" ? "admin" : "user" });
  return { ok: true, claimedLegacy: body.claimedLegacy === true };
}

export async function logout(): Promise<void> {
  await post("/api/auth/logout").catch(() => undefined);
  set({ status: "anonymous" });
}

/** Solo para pruebas. */
export function resetSessionForTests(): void {
  state = { status: "unknown" };
  restored = false;
  clearOwner();
  store()?.removeItem(SESSION_KEY);
  store()?.removeItem(QUOTA_KEY);
}
