import { compareSyncOps, type IsoTimestamp, type Quota } from "@/domain";
import { MAX_OPS_PER_BATCH, syncResponseSchema, type OpResult } from "@/sync/protocol";
import type { GastosDB } from "./db";
import type { SyncQueueItem } from "./types";

export const MAX_RETRIES = 8;
const SYNCED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/** Espera antes del reintento n (1-based): 2s, 4s, 8s … tope 5 min. */
export function backoffMs(retryCount: number): number {
  return Math.min(2000 * 2 ** Math.max(0, retryCount - 1), 5 * 60 * 1000);
}

export type SyncOutcome =
  | "idle" // nada para enviar
  | "done" // se envió todo lo pendiente
  | "offline" // sin conexión / red caída: se reintenta con backoff
  | "server_error" // el servidor respondió 5xx: se reintenta con backoff
  | "auth" // sin sesión iniciada (o vencida): no consume reintentos
  | "not_configured"; // el servidor no tiene DATABASE_URL / AUTH_SECRET

export interface SyncReport {
  outcome: SyncOutcome;
  sent: number;
  synced: number;
  /** Rechazadas por el servidor (quedan en `error` hasta que el usuario las reintente). */
  rejected: number;
  /** Fallos transitorios (quedan en `pending` con backoff, o pasan a `error` al agotar reintentos). */
  retried: number;
  /** Motivo legible del último fallo del servidor (para mostrar al usuario). */
  detail?: string;
  /** Cupo de gastos informado por el servidor en la última respuesta. */
  quota?: Quota;
}

export interface SyncOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  batchSize?: number;
  url?: string;
}

const iso = (ms: number): IsoTimestamp => new Date(ms).toISOString();

async function markTransientFailure(db: GastosDB, items: SyncQueueItem[], message: string, now: number): Promise<number> {
  await db.transaction("rw", db.sync_queue, async () => {
    for (const item of items) {
      const retryCount = item.retryCount + 1;
      if (retryCount >= MAX_RETRIES) {
        await db.sync_queue.update(item.opId, { syncStatus: "error", retryCount, lastError: `${message} (reintentos agotados)`, nextAttemptAt: null });
      } else {
        await db.sync_queue.update(item.opId, { retryCount, lastError: message, nextAttemptAt: iso(now + backoffMs(retryCount)) });
      }
    }
  });
  return items.length;
}

async function markRejected(db: GastosDB, item: SyncQueueItem, message: string): Promise<void> {
  await db.sync_queue.update(item.opId, { syncStatus: "error", lastError: message, nextAttemptAt: null });
}

function describeServerFailure(status: number, body: unknown): string {
  if (typeof body === "object" && body !== null) {
    const { hint, kind, detail } = body as { hint?: unknown; kind?: unknown; detail?: { message?: unknown } };
    if (typeof hint === "string") return hint;
    if (typeof detail?.message === "string") return `Error del servidor (${status}): ${detail.message}`;
    if (typeof kind === "string") return `Error del servidor (${status}): ${kind}`;
  }
  return `Respuesta inesperada del servidor (${status})`;
}

/** Vuelve a `pending` las operaciones en `error` (acción manual del usuario). */
export async function requeueErrors(db: GastosDB): Promise<number> {
  return db.sync_queue.where("syncStatus").equals("error").modify({ syncStatus: "pending", retryCount: 0, lastError: null, nextAttemptAt: null });
}

/**
 * Envía la cola pendiente por lotes, en orden jerárquico/cronológico.
 * Idempotente: el servidor deduplica por `opId`, así que reenviar tras perder una respuesta no duplica nada.
 */
export async function syncOnce(db: GastosDB, options: SyncOptions = {}): Promise<SyncReport> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const batchSize = Math.min(options.batchSize ?? MAX_OPS_PER_BATCH, MAX_OPS_PER_BATCH);
  const report: SyncReport = { outcome: "idle", sent: 0, synced: 0, rejected: 0, retried: 0 };

  await db.sync_queue
    .where("syncStatus")
    .equals("synced")
    .filter((item) => Date.parse(item.createdAt) < now() - SYNCED_RETENTION_MS)
    .delete();

  for (;;) {
    const due = (await db.sync_queue.where("syncStatus").equals("pending").toArray())
      .filter((item) => !item.nextAttemptAt || Date.parse(item.nextAttemptAt) <= now())
      .sort(compareSyncOps)
      .slice(0, batchSize);
    if (due.length === 0) break;
    report.sent += due.length;

    let response: Response;
    try {
      response = await fetchImpl(options.url ?? "/api/sync", {
        method: "POST",
        // La sesión viaja en una cookie HttpOnly (misma origen): el cliente nunca maneja ni guarda credenciales.
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ops: due.map(({ opId, entity, entityId, operation, payload, createdAt }) => ({ opId, entity, entityId, operation, payload, createdAt })),
        }),
      });
    } catch {
      report.sent -= due.length;
      report.retried += await markTransientFailure(db, due, "Sin conexión con el servidor", now());
      report.outcome = "offline";
      return report;
    }

    if (response.status === 401 || response.status === 403) {
      report.sent -= due.length;
      report.outcome = "auth";
      return report;
    }
    if (response.status === 503) {
      const body: unknown = await response.json().catch(() => null);
      if (typeof body === "object" && body !== null && "error" in body && body.error === "not_configured") {
        report.sent -= due.length;
        report.outcome = "not_configured";
        return report;
      }
    }
    if (response.status === 400 || response.status === 413) {
      // El lote entero es inválido: reintentar no lo arregla.
      await db.transaction("rw", db.sync_queue, async () => {
        for (const item of due) await markRejected(db, item, "El servidor rechazó la solicitud");
      });
      report.rejected += due.length;
      continue;
    }
    const payload: unknown = await response.json().catch(() => null);
    const parsed = response.ok ? syncResponseSchema.safeParse(payload) : null;
    if (!parsed?.success) {
      report.sent -= due.length;
      const reason = describeServerFailure(response.status, payload);
      report.detail = reason;
      report.retried += await markTransientFailure(db, due, reason, now());
      report.outcome = "server_error";
      return report;
    }

    if (parsed.data.quota) report.quota = parsed.data.quota;
    const byOp = new Map<string, OpResult>(parsed.data.results.map((r) => [r.opId, r]));
    const missing: SyncQueueItem[] = [];
    await db.transaction("rw", db.sync_queue, async () => {
      for (const item of due) {
        const result = byOp.get(item.opId);
        if (!result) missing.push(item);
        else if (result.status === "error") {
          await markRejected(db, item, result.error ?? "Rechazada por el servidor");
          report.rejected += 1;
        } else {
          // applied | stale | duplicate | merged: el servidor ya tiene (o descartó por LWW) este cambio.
          await db.sync_queue.update(item.opId, { syncStatus: "synced", lastError: null, nextAttemptAt: null });
          report.synced += 1;
        }
      }
    });
    if (missing.length > 0) {
      report.retried += await markTransientFailure(db, missing, "El servidor no confirmó la operación", now());
      report.outcome = "server_error";
      return report;
    }
  }

  report.outcome = report.sent > 0 ? "done" : "idle";
  return report;
}
