/**
 * Estado de instalación de la PWA. `beforeinstallprompt` (Chrome/Edge/Android) se dispara una sola vez y puede
 * ocurrir antes de que el usuario abra el panel, así que se captura a nivel de módulo desde `startInstallListener`
 * (llamado desde <App/>, siempre montado) y el panel solo lee el estado con `useSyncExternalStore`.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type InstallPlatform = "ios" | "other";

export interface InstallState {
  /** iOS/iPadOS no expone beforeinstallprompt: se instala a mano desde Safari. */
  platform: InstallPlatform;
  /** Ya corre como app instalada (ventana standalone). */
  standalone: boolean;
  /** El navegador ofreció instalar y se puede llamar a prompt(). */
  canPrompt: boolean;
  /** Se instaló durante esta sesión (appinstalled / prompt aceptado). */
  installedNow: boolean;
}

export const SERVER_INSTALL_STATE: InstallState = { platform: "other", standalone: false, canPrompt: false, installedNow: false };

let deferred: BeforeInstallPromptEvent | null = null;
let installedNow = false;
let snapshot: InstallState = SERVER_INSTALL_STATE;
let started = false;
const listeners = new Set<() => void>();

function detectPlatform(): InstallPlatform {
  const ua = navigator.userAgent;
  const iPadOs = navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1; // iPadOS se declara como Mac
  return /iPhone|iPad|iPod/.test(ua) || iPadOs ? "ios" : "other";
}

function isStandalone(): boolean {
  const iosStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iosStandalone || window.matchMedia("(display-mode: standalone)").matches;
}

function refresh() {
  snapshot = { platform: detectPlatform(), standalone: isStandalone(), canPrompt: deferred !== null, installedNow };
  listeners.forEach((l) => l());
}

/** Idempotente. Devuelve la función de limpieza. */
export function startInstallListener(): () => void {
  if (started) return () => {};
  started = true;

  const onPrompt = (e: Event) => {
    e.preventDefault(); // evita el mini-infobar y permite disparar prompt() desde nuestro botón
    deferred = e as BeforeInstallPromptEvent;
    refresh();
  };
  const onInstalled = () => {
    deferred = null;
    installedNow = true;
    refresh();
  };
  window.addEventListener("beforeinstallprompt", onPrompt);
  window.addEventListener("appinstalled", onInstalled);
  refresh();
  return () => {
    window.removeEventListener("beforeinstallprompt", onPrompt);
    window.removeEventListener("appinstalled", onInstalled);
    started = false;
  };
}

export function subscribeInstall(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function getInstallSnapshot(): InstallState {
  return snapshot;
}

/** Lanza el diálogo nativo. Devuelve el resultado, o null si no había prompt disponible. */
export async function promptInstall(): Promise<"accepted" | "dismissed" | null> {
  const event = deferred;
  if (!event) return null;
  deferred = null; // el evento solo se puede usar una vez
  await event.prompt();
  const { outcome } = await event.userChoice;
  if (outcome === "accepted") installedNow = true;
  refresh();
  return outcome;
}
