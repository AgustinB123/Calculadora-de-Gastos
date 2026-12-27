"use client";

import { useRef, useState } from "react";
import { expensesToCsv } from "@/domain";
import {
  BackupError,
  exportBackup,
  MAX_BACKUP_BYTES,
  parseBackup,
  planTotals,
  previewRestore,
  restoreBackup,
  type BackupFile,
  type RestorePlan,
} from "@/offline/backup";
import { getLocalDb } from "@/offline/db";
import { CSV_BOM, downloadText, todayStamp } from "./download";
import { ghostBtn, primaryBtn } from "./ui";

interface Pending {
  backup: BackupFile;
  plan: RestorePlan;
  fileName: string;
}

export function BackupPanel() {
  const fileInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function downloadJson() {
    const backup = await exportBackup(getLocalDb());
    downloadText(`gastos-respaldo-${todayStamp()}.json`, "application/json", JSON.stringify(backup, null, 2));
    setMessage({ kind: "ok", text: "Respaldo descargado. Guardalo en un lugar seguro: contiene todos tus gastos." });
  }

  async function downloadCsv() {
    const db = getLocalDb();
    const [expenses, categories, subcategories] = await Promise.all([
      db.expenses.orderBy("spentAt").filter((e) => e.deletedAt === null).toArray(),
      db.categories.toArray(),
      db.subcategories.toArray(),
    ]);
    const csv = expensesToCsv(expenses, {
      category: new Map(categories.map((c) => [c.id, c.name])),
      subcategory: new Map(subcategories.map((s) => [s.id, s.name])),
    });
    downloadText(`gastos-${todayStamp()}.csv`, "text/csv", CSV_BOM + csv);
  }

  async function onFile(file: File | undefined) {
    setMessage(null);
    setPending(null);
    if (!file) return;
    if (file.size > MAX_BACKUP_BYTES) return setMessage({ kind: "error", text: "El archivo es demasiado grande para ser un respaldo." });
    setBusy(true);
    try {
      const backup = parseBackup(await file.text());
      setPending({ backup, plan: await previewRestore(getLocalDb(), backup), fileName: file.name });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof BackupError ? e.message : "No se pudo leer el archivo." });
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function confirmRestore() {
    if (!pending) return;
    setBusy(true);
    try {
      const plan = await restoreBackup(getLocalDb(), pending.backup);
      const { added, updated } = planTotals(plan);
      setMessage({ kind: "ok", text: `Restauración completa: ${added} nuevos, ${updated} actualizados, ${plan.skipped} sin cambios. Los cambios se sincronizarán automáticamente.` });
      setPending(null);
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof BackupError ? e.message : "No se pudo restaurar. No se modificó ningún dato." });
    } finally {
      setBusy(false);
    }
  }

  const totals = pending ? planTotals(pending.plan) : null;

  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-lg font-semibold">Exportar y respaldo</h2>
      <div className="grid grid-cols-2 gap-2">
        <button className={ghostBtn} onClick={() => void downloadCsv()}>Gastos en CSV</button>
        <button className={ghostBtn} onClick={() => void downloadJson()}>Respaldo JSON</button>
      </div>
      <p className="text-xs text-muted">
        El CSV es para planillas (fecha, monto, cotización y valor en ARS de cada gasto). El respaldo JSON incluye todo, también presupuestos y cotizaciones.
      </p>

      <div className="border-t border-line/60 pt-3">
        <label className="block text-sm font-medium text-muted" htmlFor="restore-file">Restaurar desde un respaldo (.json)</label>
        <input id="restore-file" ref={fileInput} type="file" accept="application/json,.json" disabled={busy} className="mt-1 block w-full text-sm" onChange={(e) => void onFile(e.target.files?.[0])} />
        <p className="mt-1 text-xs text-muted">Restaurar <strong>fusiona</strong>: no borra lo que ya tenés, y ante un mismo gasto se queda con la versión más reciente.</p>
      </div>

      {pending && totals && (
        <div className="rounded-xl bg-gold/10 p-3 text-sm text-ink" role="status">
          <div className="font-medium">{pending.fileName}</div>
          <div>
            {totals.added} nuevos · {totals.updated} a actualizar · {pending.plan.skipped} sin cambios
            {pending.plan.merged > 0 && ` · ${pending.plan.merged} categorías/detalles unidos por nombre`}
          </div>
          <div className="mt-2 flex gap-2">
            <button className={primaryBtn} disabled={busy || (totals.added === 0 && totals.updated === 0)} onClick={() => void confirmRestore()}>Restaurar</button>
            <button className={ghostBtn} onClick={() => setPending(null)}>Cancelar</button>
          </div>
        </div>
      )}

      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={`rounded-xl px-3 py-2 text-sm ${message.kind === "error" ? "bg-bad-bg text-bad" : "bg-ok-bg text-ok"}`}>
          {message.text}
        </p>
      )}
    </section>
  );
}
