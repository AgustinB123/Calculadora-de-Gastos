"use client";

import { useCallback, useEffect, useState } from "react";
import { divideCustom, divideEqually, currencyInfo, currencyLabel, formatMoney, parseDecimal } from "@/domain";
import { useActiveCurrencyCodes } from "@/offline/hooks";
import type { CreatedExpenseView, CreatedShareView, OwedShareView, ShareStatus } from "@/shared/service";
import { DecimalInput } from "./DecimalInput";
import { compressImage, ImageError } from "./image";
import { ghostBtn, inputClass, labelClass, primaryBtn } from "./ui";

interface Data {
  created: CreatedExpenseView[];
  owed: OwedShareView[];
}
interface Found {
  id: string;
  email: string;
}

const ERRORS: Record<string, string> = {
  invalid_input: "Revisá los datos del gasto.",
  invalid_participant: "Algún participante no es válido.",
  invalid_split: "La división no es válida: revisá los montos.",
  invalid_state: "Ese pago ya cambió de estado. Actualizá la lista.",
  has_payments: "No se puede cancelar: ya hay pagos en curso.",
  not_found: "No se encontró (puede que ya no exista).",
  rate_limited: "Demasiados pedidos seguidos. Esperá un momento.",
  unauthorized: "Iniciá sesión de nuevo.",
};

async function api<T>(path: string, init: RequestInit = {}): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  try {
    const r = await fetch(path, { credentials: "same-origin", cache: "no-store", ...init });
    const body = (await r.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>;
    if (!r.ok) return { ok: false, message: ERRORS[body.error ?? ""] ?? "No se pudo completar la operación." };
    return { ok: true, value: body as T };
  } catch {
    return { ok: false, message: "Sin conexión: esta sección necesita internet." };
  }
}
const post = (path: string, body: unknown) => api<unknown>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

function StatusChip({ status, role }: { status: ShareStatus; role: "creditor" | "debtor" }) {
  const map = {
    pending: ["Pendiente", "bg-surface-2 text-muted"],
    marked_paid: [role === "creditor" ? "Pago pendiente de aprobación" : "Esperando aprobación", "bg-warn-bg text-yellow"],
    paid: ["Pagado / Saldado", "bg-ok-bg text-ok"],
  } as const;
  const [text, cls] = map[status];
  return <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${cls}`}>{text}</span>;
}

export function FriendsPanel() {
  const [data, setData] = useState<Data | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [proofOf, setProofOf] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    const r = await api<Data>("/api/shared");
    if (r.ok) setData(r.value);
    else setMessage({ kind: "error", text: r.message });
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial desde el servidor
    void load();
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  async function act(shareId: string, action: "mark_paid" | "confirm" | "reject", proof?: File | null) {
    setMessage(null);
    if (proof) {
      let blob: Blob;
      try {
        blob = await compressImage(proof);
      } catch (e) {
        return setMessage({ kind: "error", text: e instanceof ImageError ? e.message : "No se pudo preparar la imagen." });
      }
      const up = await api<unknown>(`/api/shared/shares/${shareId}/proof`, { method: "PUT", headers: { "content-type": "image/jpeg" }, body: blob });
      if (!up.ok) return setMessage({ kind: "error", text: up.message });
    }
    const r = await post(`/api/shared/shares/${shareId}`, { action });
    setMessage(r.ok ? { kind: "ok", text: action === "mark_paid" ? "Avisaste que pagaste. Falta que lo confirmen." : action === "confirm" ? "Pago confirmado." : "Pago rechazado: volvió a pendiente." } : { kind: "error", text: r.message });
    await load();
  }

  async function cancel(id: string) {
    if (!window.confirm("¿Cancelar este gasto compartido para todos?")) return;
    const r = await api<unknown>(`/api/shared/${id}`, { method: "DELETE" });
    setMessage(r.ok ? null : { kind: "error", text: r.message });
    await load();
  }

  const pendingApproval = data?.created.flatMap((e) => e.shares).filter((s) => s.status === "marked_paid").length ?? 0;

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Gastos compartidos</h2>
        <div className="flex gap-2">
          <button className={ghostBtn} onClick={() => void load()}>Actualizar</button>
          <button className={primaryBtn + " !px-3 !py-2 !text-sm"} onClick={() => setCreating((v) => !v)}>{creating ? "Cerrar" : "+ Nuevo"}</button>
        </div>
      </div>
      <p className="text-xs text-muted">Esta sección usa internet (no funciona sin conexión). Solo ven cada gasto quienes participan.</p>

      {message && (
        <p role={message.kind === "error" ? "alert" : "status"} className={`rounded-xl px-3 py-2 text-sm ${message.kind === "error" ? "bg-bad-bg text-bad" : "bg-ok-bg text-ok"}`}>{message.text}</p>
      )}

      {creating && <CreateForm onCreated={() => { setCreating(false); setMessage({ kind: "ok", text: "Gasto compartido creado." }); void load(); }} />}

      {data === null ? (
        <p className="text-sm text-muted">Cargando…</p>
      ) : (
        <>
          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-muted">
              Me deben {pendingApproval > 0 && <span className="ml-1 rounded-full bg-warn-bg px-2 py-0.5 text-xs text-yellow">{pendingApproval} para aprobar</span>}
            </h3>
            {data.created.length === 0 && <p className="text-sm text-muted">No creaste gastos compartidos.</p>}
            {data.created.map((e) => (
              <div key={e.id} className="space-y-2 rounded-xl border border-line bg-surface p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{e.description}</div>
                    <div className="text-xs text-muted">Total {formatMoney(e.totalAmount, e.currency)} · cobrás en: {e.paymentInfo}</div>
                  </div>
                  {e.shares.every((s) => s.status === "pending") && <button className={`${ghostBtn} text-bad`} onClick={() => void cancel(e.id)}>Cancelar</button>}
                </div>
                {e.shares.map((s: CreatedShareView) => (
                  <div key={s.shareId} className="space-y-2 rounded-lg bg-surface-2 p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="min-w-0 break-all">{s.debtorEmail} · <strong>{formatMoney(s.amount, e.currency)}</strong></span>
                      <StatusChip status={s.status} role="creditor" />
                    </div>
                    {s.status === "marked_paid" && (
                      <div className="space-y-2">
                        {s.hasProof && <button className="text-sm text-gold underline" onClick={() => setProofOf(proofOf === s.shareId ? null : s.shareId)}>{proofOf === s.shareId ? "Ocultar comprobante" : "Ver comprobante"}</button>}
                        {proofOf === s.shareId && (
                          // eslint-disable-next-line @next/next/no-img-element -- imagen autenticada del propio servidor
                          <img src={`/api/shared/shares/${s.shareId}/proof`} alt="Comprobante de pago" className="max-h-80 w-full rounded-lg object-contain" />
                        )}
                        <div className="flex gap-2">
                          <button className={primaryBtn + " !px-3 !py-2 !text-sm"} onClick={() => void act(s.shareId, "confirm")}>Confirmar que lo recibí</button>
                          <button className={ghostBtn} onClick={() => void act(s.shareId, "reject")}>No lo recibí</button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>

          <div className="space-y-3">
            <h3 className="text-sm font-semibold text-muted">Yo debo</h3>
            {data.owed.length === 0 && <p className="text-sm text-muted">No tenés pagos pendientes con amigos.</p>}
            {data.owed.map((s) => (
              <OwedCard key={s.shareId} share={s} onAct={act} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function OwedCard({ share: s, onAct }: { share: OwedShareView; onAct: (id: string, action: "mark_paid", proof?: File | null) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-medium">{s.description}</div>
          <div className="text-sm">Debés <strong>{formatMoney(s.amount, s.currency)}</strong> a <span className="break-all">{s.creatorEmail}</span></div>
        </div>
        <StatusChip status={s.status} role="debtor" />
      </div>
      <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-2 p-2 text-sm">
        <span className="min-w-0 break-all"><span className="text-xs text-muted">Transferir a:</span> {s.paymentInfo}</span>
        <button
          className={ghostBtn}
          onClick={() => void navigator.clipboard?.writeText(s.paymentInfo).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}
        >
          {copied ? "Copiado" : "Copiar"}
        </button>
      </div>
      {s.status === "pending" && (
        <div className="space-y-2">
          <label className={labelClass} htmlFor={`proof-${s.shareId}`}>Comprobante (opcional)</label>
          <input id={`proof-${s.shareId}`} type="file" accept="image/*" className="block w-full text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <button className={`${primaryBtn} w-full`} disabled={busy} onClick={() => { setBusy(true); void onAct(s.shareId, "mark_paid", file).finally(() => setBusy(false)); }}>
            {busy ? "Enviando…" : "Marcar como pagado"}
          </button>
        </div>
      )}
      {s.status === "marked_paid" && <p className="text-xs text-muted">Ya avisaste el pago{s.hasProof ? " y adjuntaste el comprobante" : ""}. {s.creatorEmail} tiene que confirmarlo.</p>}
    </div>
  );
}

function CreateForm({ onCreated }: { onCreated: () => void }) {
  const codes = useActiveCurrencyCodes();
  const [description, setDescription] = useState("");
  const [total, setTotal] = useState("");
  const [currency, setCurrency] = useState("ARS");
  const [paymentInfo, setPaymentInfo] = useState("");
  const [mode, setMode] = useState<"equal" | "custom">("equal");
  const [includeSelf, setIncludeSelf] = useState(true);
  const [people, setPeople] = useState<(Found & { amount: string })[]>([]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Found[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 3) return;
    const timer = setTimeout(() => {
      void api<{ users: Found[] }>(`/api/users/search?q=${encodeURIComponent(q)}`).then((r) => r.ok && setResults(r.value.users));
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  const totalNum = parseDecimal(total);
  const decimals = currencyInfo(currency).decimals;
  let preview: number[] | null = null;
  try {
    if (totalNum !== null && totalNum > 0 && people.length > 0) {
      preview = mode === "equal" ? divideEqually(totalNum, people.length, includeSelf, currency, decimals).shares : divideCustom(totalNum, people.map((p) => parseDecimal(p.amount) ?? 0), currency).shares;
    }
  } catch {
    preview = null;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (totalNum === null || totalNum <= 0) return setError("Ingresá cuánto gastaste.");
    if (people.length === 0) return setError("Elegí al menos un participante.");
    setBusy(true);
    const r = await post("/api/shared", {
      description,
      totalAmount: totalNum,
      currency,
      paymentInfo,
      mode,
      includeSelf,
      participants: people.map((p) => ({ userId: p.id, ...(mode === "custom" ? { amount: parseDecimal(p.amount) ?? 0 } : {}) })),
    });
    setBusy(false);
    if (r.ok) onCreated();
    else setError(r.message);
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-gold/40 bg-surface p-4">
      <div>
        <label className={labelClass} htmlFor="sh-desc">¿Qué se pagó?</label>
        <input id="sh-desc" className={inputClass} maxLength={120} placeholder="Asado del sábado" value={description} onChange={(e) => setDescription(e.target.value)} required />
      </div>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <div>
          <label className={labelClass} htmlFor="sh-total">Total que gastaste</label>
          <DecimalInput id="sh-total" className={inputClass} value={total} onValueChange={setTotal} placeholder="0" />
        </div>
        <div>
          <label className={labelClass} htmlFor="sh-cur">Moneda</label>
          <select id="sh-cur" className={`${inputClass} h-[3.4rem]`} value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {codes.map((c) => <option key={c} value={c}>{currencyLabel(c)}</option>)}
          </select>
        </div>
      </div>
      <div>
        <label className={labelClass} htmlFor="sh-pay">Alias / CBU para que te paguen</label>
        <input id="sh-pay" className={inputClass} maxLength={200} placeholder="mi.alias.mp" value={paymentInfo} onChange={(e) => setPaymentInfo(e.target.value)} required />
      </div>

      <div className="space-y-2">
        <label className={labelClass} htmlFor="sh-search">Agregar amigos (buscá por correo)</label>
        <input id="sh-search" type="search" className={inputClass} placeholder="Escribí al menos 3 letras…" value={query} onChange={(e) => { setQuery(e.target.value); if (e.target.value.trim().length < 3) setResults([]); }} />
        {query.trim().length >= 3 && (
          <ul className="space-y-1">
            {results.filter((u) => !people.some((p) => p.id === u.id)).map((u) => (
              <li key={u.id}>
                <button type="button" className={`${ghostBtn} w-full text-left`} onClick={() => { setPeople((p) => [...p, { ...u, amount: "" }]); setQuery(""); setResults([]); }}>+ {u.email}</button>
              </li>
            ))}
            {results.length === 0 && <li className="text-xs text-muted">Sin resultados. Tu amigo tiene que tener cuenta.</li>}
          </ul>
        )}
      </div>

      <div className="flex gap-1" role="group" aria-label="Cómo dividir">
        {([["equal", "Partes iguales"], ["custom", "Montos personalizados"]] as const).map(([id, label]) => (
          <button key={id} type="button" aria-pressed={mode === id} className={`${ghostBtn} ${mode === id ? "!border-gold !text-gold" : ""}`} onClick={() => setMode(id)}>{label}</button>
        ))}
      </div>
      {mode === "equal" && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={includeSelf} onChange={(e) => setIncludeSelf(e.target.checked)} /> Yo también pago una parte
        </label>
      )}

      {people.length > 0 && (
        <ul className="space-y-2">
          {people.map((p, i) => (
            <li key={p.id} className="flex items-center gap-2 rounded-lg bg-surface-2 p-2 text-sm">
              <span className="min-w-0 flex-1 break-all">{p.email}</span>
              {mode === "custom" ? (
                <DecimalInput className={`${inputClass} !w-28 !py-1.5 text-sm`} aria-label={`Monto de ${p.email}`} value={p.amount} onValueChange={(v) => setPeople((all) => all.map((x) => (x.id === p.id ? { ...x, amount: v } : x)))} placeholder="0" />
              ) : (
                <strong>{preview ? formatMoney(preview[i]!, currency) : "—"}</strong>
              )}
              <button type="button" className="text-muted" aria-label={`Quitar a ${p.email}`} onClick={() => setPeople((all) => all.filter((x) => x.id !== p.id))}>✕</button>
            </li>
          ))}
        </ul>
      )}
      {mode === "custom" && totalNum !== null && people.length > 0 && !preview && <p className="text-xs text-yellow">Los montos deben ser mayores a 0 y no pasar del total.</p>}

      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <button className={`${primaryBtn} w-full`} type="submit" disabled={busy}>{busy ? "Creando…" : "Crear y avisar a los participantes"}</button>
    </form>
  );
}
