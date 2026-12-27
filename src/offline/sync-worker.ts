import { getLocalDb } from "./db";
import { setQuotaState } from "./quota";
import { getSession, refreshSession, subscribeSession } from "./session";
import { syncOnce, type SyncReport } from "./sync-engine";

const POLL_MS = 30_000;
const DEBOUNCE_MS = 1_500;

// ---- Estado observable (para la UI) ----

export interface SyncUiState {
  running: boolean;
  report: SyncReport | null;
  finishedAt: string | null;
}
let state: SyncUiState = { running: false, report: null, finishedAt: null };
const listeners = new Set<() => void>();
const setState = (next: SyncUiState) => {
  state = next;
  listeners.forEach((l) => l());
};
export const getSyncState = () => state;
export function subscribeSyncState(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// ---- Ejecución ----

const IDLE: SyncReport = { outcome: "idle", sent: 0, synced: 0, rejected: 0, retried: 0 };
let inflight: Promise<SyncReport> | null = null;

/** Un solo ciclo a la vez en esta pestaña, y un solo ciclo entre pestañas (Web Locks) para no duplicar envíos. */
async function exclusive<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  if (typeof navigator === "undefined" || !navigator.locks) return fn();
  const result = await navigator.locks.request("gastos-sync", { ifAvailable: true }, (lock) => (lock ? fn() : null));
  return result ?? fallback;
}

export function triggerSync(): Promise<SyncReport> {
  if (inflight) return inflight;
  setState({ ...state, running: true });
  inflight = exclusive(() => syncOnce(getLocalDb()), IDLE)
    .catch((): SyncReport => ({ ...IDLE, outcome: "server_error" }))
    .then((report) => {
      // 401: la sesión venció o se cerró en otro lado; se consulta para que la UI pida iniciar sesión.
      if (report.outcome === "auth") void refreshSession();
      if (report.quota) setQuotaState(report.quota);
      setState({ running: false, report, finishedAt: new Date().toISOString() });
      return report;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/**
 * Arranca el worker: sincroniza al abrir, al volver la conexión, al volver a la pestaña,
 * cada 30 s (cubre el backoff) y poco después de cada cambio local. Devuelve la función de limpieza.
 */
export function startSyncWorker(): () => void {
  const db = getLocalDb();
  let timer: ReturnType<typeof setTimeout> | null = null;

  // Sin sesión no hay nada que enviar (la app local funciona igual); evita golpear el servidor con 401 cada 30 s.
  const run = () => {
    if (navigator.onLine && getSession().status !== "anonymous") void triggerSync();
  };
  let lastStatus = getSession().status;
  const unsubscribeSession = subscribeSession(() => {
    const { status } = getSession();
    if (status === "user" && lastStatus !== "user") void triggerSync(); // recién inició sesión: enviar lo acumulado
    lastStatus = status;
  });
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, DEBOUNCE_MS);
  };
  const onVisible = () => document.visibilityState === "visible" && run();

  db.sync_queue.hook("creating", schedule);
  window.addEventListener("online", run);
  document.addEventListener("visibilitychange", onVisible);
  const interval = setInterval(run, POLL_MS);
  void refreshSession().then(run);

  return () => {
    db.sync_queue.hook("creating").unsubscribe(schedule);
    window.removeEventListener("online", run);
    document.removeEventListener("visibilitychange", onVisible);
    clearInterval(interval);
    unsubscribeSession();
    if (timer) clearTimeout(timer);
  };
}
