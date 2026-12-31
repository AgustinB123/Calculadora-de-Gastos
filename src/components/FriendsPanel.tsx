"use client";

import { useCallback, useEffect, useState } from "react";
import {
  BASE_CURRENCY,
  MAX_SHARED_RATES,
  currencyInfo,
  currencyLabel,
  describeRate,
  divideCustom,
  divideEqually,
  equivalents,
  formatMoney,
  paymentCurrencyLabel,
  parseDecimal,
  type FxRates,
} from "@/domain";
import { useActiveCurrencyCodes, useFxRates } from "@/offline/hooks";
import type { CreatedExpenseView, CreatedShareView, OwedShareView, ShareStatus } from "@/shared/service";
import { DecimalInput } from "./DecimalInput";
import { compressImage, ImageError } from "./image";
import { ghostBtn, inputClass, labelClass, primaryBtn } from "./ui";

interface Data {
  created: CreatedExpenseView[];
  owed: OwedShareView[];
}
const fullName = (u: { firstName?: string; lastName?: string }) => [u.firstName, u.lastName].filter((x) => x && x !== "-").join(" ");

interface Found {
  id: string;
  email: string;
  firstName?: string;
  lastName?: string;
}

const ERRORS: Record<string, string> = {
  invalid_input: "Revisá los datos del gasto.",
  invalid_participant: "Algún participante no es válido.",
  invalid_split: "La división no es válida: revisá los montos.",
  invalid_state: "Ese pago ya cambió de estado. Actualizá la lista.",
  has_payments: "No se puede cancelar: ya hay pagos en curso.",
  not_found: "No se encontró (puede que ya no exista).",
  forbidden: "Solo quien creó el gasto puede modificarlo.",
  share_locked: "Alguien tiene un pago en curso o saldado: rechazá ese pago antes de quitarlo o cambiar su monto.",
  currency_locked: "No se puede cambiar la moneda: ya hay pagos en curso o saldados.",
  settled: "Ya está todo saldado: no se puede editar.",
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

/** Cotizaciones de referencia visibles para todos: "1 USD = $1.250 ARS". */
function RatesLine({ rates }: { rates: Record<string, number> }) {
  const lines = Object.keys(rates).map((c) => describeRate(c, rates)).filter((l): l is string => l !== null);
  return lines.length > 0 ? <p className="text-xs text-muted">Cotización: {lines.join(" · ")}</p> : null;
}

/** Datos del cobro compartidos por la tarjeta del acreedor y la del deudor. */
function PaymentDetails({ paymentInfo, paymentCurrency, paymentNote, rates }: { paymentInfo: string; paymentCurrency: string; paymentNote: string | null; rates: Record<string, number> }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-1 rounded-lg bg-surface-2 p-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 break-all"><span className="text-xs text-muted">Transferir a:</span> {paymentInfo}</span>
        <button className={ghostBtn} onClick={() => void navigator.clipboard?.writeText(paymentInfo).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
          {copied ? "Copiado" : "Copiar"}
        </button>
      </div>
      <p className="text-xs font-semibold text-gold">{paymentCurrencyLabel(paymentCurrency)}</p>
      {paymentNote && <p className="text-xs">📝 {paymentNote}</p>}
      <RatesLine rates={rates} />
    </div>
  );
}

/** Editor de cotizaciones de referencia (ARS por 1 unidad). Las monedas involucradas están siempre; se pueden sumar otras. */
function RatesEditor({ required, extras, setExtras, values, setValues, memory }: {
  required: string[];
  extras: string[];
  setExtras: (v: string[]) => void;
  values: Record<string, string>;
  setValues: (v: Record<string, string>) => void;
  memory: FxRates;
}) {
  const codes = useActiveCurrencyCodes();
  const shown = [...new Set([...required, ...extras])];
  const addable = codes.filter((c) => c !== BASE_CURRENCY && !shown.includes(c));
  return (
    <fieldset className="space-y-2 rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-medium text-muted">Cotizaciones de referencia</legend>
      <p className="text-xs text-muted">Cuántos {BASE_CURRENCY} vale 1 unidad. Todos ven estos mismos números y no cambian solos; con ellas se calculan los equivalentes.</p>
      {shown.length === 0 && <p className="text-xs text-muted">Si el gasto y el alias son en {BASE_CURRENCY} no hace falta, pero podés sumar otras monedas.</p>}
      {shown.map((c) => (
        <div key={c} className="flex items-center gap-2">
          <span className="w-24 shrink-0 text-sm">1 {c} =</span>
          <DecimalInput
            className={`${inputClass} !py-1.5 text-sm`}
            aria-label={`Cotización de ${c} en ${BASE_CURRENCY}`}
            placeholder={memory[c] ? String(memory[c]!.rateToBase) : "0"}
            value={values[c] ?? (memory[c] ? String(memory[c]!.rateToBase) : "")}
            onValueChange={(v) => setValues({ ...values, [c]: v })}
          />
          <span className="text-sm text-muted">{BASE_CURRENCY}</span>
          {!required.includes(c) && <button type="button" className="text-muted" aria-label={`Quitar ${c}`} onClick={() => setExtras(extras.filter((x) => x !== c))}>✕</button>}
        </div>
      ))}
      {addable.length > 0 && shown.length < MAX_SHARED_RATES && (
        <select className={`${inputClass} !py-1.5 text-sm`} aria-label="Sumar otra moneda de referencia" value="" onChange={(e) => e.target.value && setExtras([...extras, e.target.value])}>
          <option value="">+ Sumar otra moneda…</option>
          {addable.map((c) => <option key={c} value={c}>{currencyLabel(c)}</option>)}
        </select>
      )}
    </fieldset>
  );
}

/** Convierte lo tipeado en `{USD: 1250}` (se omiten las vacías o inválidas). */
function collectRates(shown: string[], values: Record<string, string>, memory: FxRates): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of shown) {
    const n = parseDecimal(values[c] ?? (memory[c] ? String(memory[c]!.rateToBase) : ""));
    if (n !== null && n > 0) out[c] = n;
  }
  return out;
}

const involved = (currency: string, paymentCurrency: string) => [...new Set([currency, paymentCurrency])].filter((c) => c !== BASE_CURRENCY);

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
  const [editing, setEditing] = useState<string | null>(null);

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

      {creating && <SharedForm onDone={() => { setCreating(false); setMessage({ kind: "ok", text: "Gasto compartido creado." }); void load(); }} />}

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
                    <div className="text-xs text-muted">Total {formatMoney(e.totalAmount, e.currency)}</div>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {e.shares.some((s) => s.status !== "paid") && <button className={ghostBtn} onClick={() => setEditing(editing === e.id ? null : e.id)}>{editing === e.id ? "Cerrar" : "Editar"}</button>}
                    {e.shares.every((s) => s.status === "pending") && <button className={`${ghostBtn} text-bad`} onClick={() => void cancel(e.id)}>Cancelar</button>}
                  </div>
                </div>
                <PaymentDetails paymentInfo={e.paymentInfo} paymentCurrency={e.paymentCurrency} paymentNote={e.paymentNote} rates={e.rates} />
                {editing === e.id && <SharedForm expense={e} onDone={() => { setEditing(null); setMessage({ kind: "ok", text: "Gasto actualizado: todos ven los datos nuevos." }); void load(); }} />}
                {e.shares.map((s: CreatedShareView) => (
                  <div key={s.shareId} className="space-y-2 rounded-lg bg-surface-2 p-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="min-w-0 break-all">{s.debtorEmail} · <strong>{formatMoney(s.amount, e.currency)}</strong></span>
                      <StatusChip status={s.status} role="creditor" />
                    </div>
                    <Equivalents amount={s.amount} currency={e.currency} rates={e.rates} />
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

/** "Equivale a: 62.500,00 ARS · 50,00 BRL" según el snapshot de cotizaciones del gasto. */
function Equivalents({ amount, currency, rates, highlight }: { amount: number; currency: string; rates: Record<string, number>; highlight?: string }) {
  const list = equivalents(amount, currency, rates);
  if (list.length === 0) return null;
  const target = highlight && highlight !== currency ? list.find((x) => x.currency === highlight) : undefined;
  return (
    <div className="space-y-0.5 text-xs text-muted">
      {target && <p className="text-sm font-semibold text-ink">Para pagar en {target.currency}: {formatMoney(target.amount, target.currency)}</p>}
      <p>Equivale a: {list.map((x) => formatMoney(x.amount, x.currency)).join(" · ")}</p>
    </div>
  );
}

function OwedCard({ share: s, onAct }: { share: OwedShareView; onAct: (id: string, action: "mark_paid", proof?: File | null) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-2 rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-medium">{s.description}</div>
          <div className="text-sm">Debés <strong>{formatMoney(s.amount, s.currency)}</strong> a <span className="break-all">{s.creatorEmail}</span></div>
        </div>
        <StatusChip status={s.status} role="debtor" />
      </div>
      <Equivalents amount={s.amount} currency={s.currency} rates={s.rates} highlight={s.paymentCurrency} />
      <PaymentDetails paymentInfo={s.paymentInfo} paymentCurrency={s.paymentCurrency} paymentNote={s.paymentNote} rates={s.rates} />
      {s.paymentCurrency !== s.currency && equivalents(s.amount, s.currency, s.rates).every((x) => x.currency !== s.paymentCurrency) && (
        <p className="text-xs text-yellow">El alias cobra en {s.paymentCurrency} pero el cobrador no cargó la cotización: consultale cuánto transferir.</p>
      )}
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

interface Person {
  id: string;
  email: string;
  firstName?: string;
  lastName?: string;
  amount: string;
  /** Con un pago pendiente de aprobación o saldado: no se puede quitar ni cambiar su monto. */
  locked: boolean;
}

/**
 * Crear un gasto compartido o, con `expense`, editarlo (solo el creador; el servidor lo verifica).
 * Al editar se puede cambiar total, moneda, reparto, participantes, alias, moneda del alias, aclaración y cotizaciones.
 */
function SharedForm({ expense, onDone }: { expense?: CreatedExpenseView; onDone: () => void }) {
  const codes = useActiveCurrencyCodes();
  const memory = useFxRates() ?? {};
  const editing = expense !== undefined;
  const [description, setDescription] = useState(expense?.description ?? "");
  const [total, setTotal] = useState(expense ? String(expense.totalAmount) : "");
  const [currency, setCurrency] = useState(expense?.currency ?? "ARS");
  const [paymentInfo, setPaymentInfo] = useState(expense?.paymentInfo ?? "");
  const [paymentCurrency, setPaymentCurrency] = useState<string | null>(expense?.paymentCurrency ?? null); // null = la misma del gasto
  const [note, setNote] = useState(expense?.paymentNote ?? "");
  const [extras, setExtras] = useState<string[]>(() => (expense ? Object.keys(expense.rates).filter((c) => !involved(expense.currency, expense.paymentCurrency).includes(c)) : []));
  const [rateValues, setRateValues] = useState<Record<string, string>>(() => (expense ? Object.fromEntries(Object.entries(expense.rates).map(([c, v]) => [c, String(v)])) : {}));
  // Al editar se parte de los montos actuales (modo "personalizado") para no recalcular nada sin querer.
  const [mode, setMode] = useState<"equal" | "custom">(editing ? "custom" : "equal");
  const [includeSelf, setIncludeSelf] = useState(true);
  const [people, setPeople] = useState<Person[]>(() => expense?.shares.map((s) => ({ id: s.debtorId, email: s.debtorEmail, amount: String(s.amount), locked: s.status !== "pending" })) ?? []);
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

  const effectivePayCurrency = paymentCurrency ?? currency;
  const required = involved(currency, effectivePayCurrency);
  const totalNum = parseDecimal(total);
  const decimals = currencyInfo(currency).decimals;
  const currencyOptions = expense && !codes.includes(expense.currency) ? [...codes, expense.currency] : codes;
  const payOptions = expense && !codes.includes(expense.paymentCurrency) ? [...codes, expense.paymentCurrency] : codes;
  const locksCurrency = editing && people.some((p) => p.locked);

  // Lo que se le asigna a cada uno (las partes bloqueadas conservan su monto).
  let preview: number[] | null = null;
  try {
    if (totalNum !== null && totalNum > 0 && people.length > 0) {
      const asked = mode === "equal" ? divideEqually(totalNum, people.length, includeSelf, currency, decimals).shares : divideCustom(totalNum, people.map((p) => parseDecimal(p.amount) ?? 0), currency).shares;
      preview = asked.map((a, i) => (people[i]!.locked ? (parseDecimal(people[i]!.amount) ?? a) : a));
      if (preview.reduce((a, b) => a + b, 0) > totalNum + 1e-9) preview = null;
    }
  } catch {
    preview = null;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (totalNum === null || totalNum <= 0) return setError("Ingresá cuánto gastaste.");
    if (people.length === 0) return setError("Elegí al menos un participante.");
    const payload = {
      totalAmount: totalNum,
      currency,
      paymentInfo,
      paymentCurrency: effectivePayCurrency,
      paymentNote: note,
      rates: collectRates([...new Set([...required, ...extras])], rateValues, memory),
      mode,
      includeSelf,
      participants: people.map((p, i) => ({ userId: p.id, ...(mode === "custom" ? { amount: p.locked ? (parseDecimal(p.amount) ?? 0) : (parseDecimal(p.amount) ?? preview?.[i] ?? 0) } : {}) })),
    };
    setBusy(true);
    const r = expense
      ? await api<unknown>(`/api/shared/${expense.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
      : await post("/api/shared", { description, ...payload });
    setBusy(false);
    if (r.ok) onDone();
    else setError(r.message);
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl border border-gold/40 bg-surface p-4">
      {editing ? (
        <p className="text-sm font-medium">Editando: {expense.description}</p>
      ) : (
        <div>
          <label className={labelClass} htmlFor="sh-desc">¿Qué se pagó?</label>
          <input id="sh-desc" className={inputClass} maxLength={120} placeholder="Asado del sábado" value={description} onChange={(e) => setDescription(e.target.value)} required />
        </div>
      )}
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <div>
          <label className={labelClass} htmlFor="sh-total">Total que gastaste</label>
          <DecimalInput id="sh-total" className={inputClass} value={total} onValueChange={setTotal} placeholder="0" />
        </div>
        <div>
          <label className={labelClass} htmlFor="sh-cur">Moneda</label>
          <select id="sh-cur" className={`${inputClass} h-[3.4rem]`} value={currency} disabled={locksCurrency} onChange={(e) => setCurrency(e.target.value)}>
            {currencyOptions.map((c) => <option key={c} value={c}>{currencyLabel(c)}</option>)}
          </select>
        </div>
      </div>
      {locksCurrency && <p className="text-xs text-muted">La moneda no se puede cambiar: ya hay pagos en curso o saldados.</p>}
      <div>
        <label className={labelClass} htmlFor="sh-pay">Alias / CBU para que te paguen</label>
        <input id="sh-pay" className={inputClass} maxLength={200} placeholder="mi.alias.mp" value={paymentInfo} onChange={(e) => setPaymentInfo(e.target.value)} required />
      </div>
      <div>
        <label className={labelClass} htmlFor="sh-paycur">Moneda en la que cobrás ese alias</label>
        <select id="sh-paycur" className={inputClass} value={effectivePayCurrency} onChange={(e) => setPaymentCurrency(e.target.value)}>
          {payOptions.map((c) => <option key={c} value={c}>{currencyLabel(c)}</option>)}
        </select>
      </div>
      <div>
        <label className={labelClass} htmlFor="sh-note">Aclaración (opcional)</label>
        <input id="sh-note" className={inputClass} maxLength={200} placeholder="Ej: Banco Galicia - Caja de ahorro USD" value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <RatesEditor required={required} extras={extras} setExtras={setExtras} values={rateValues} setValues={setRateValues} memory={memory} />

      <div className="space-y-2">
        <label className={labelClass} htmlFor="sh-search">{editing ? "Sumar amigos (buscá por nombre, apellido o correo)" : "Agregar amigos (buscá por nombre, apellido o correo)"}</label>
        <input id="sh-search" type="search" className={inputClass} placeholder="Escribí al menos 3 letras…" value={query} onChange={(e) => { setQuery(e.target.value); if (e.target.value.trim().length < 3) setResults([]); }} />
        {query.trim().length >= 3 && (
          <ul className="space-y-1">
            {results.filter((u) => !people.some((p) => p.id === u.id)).map((u) => (
              <li key={u.id}>
                <button type="button" className={`${ghostBtn} w-full text-left`} onClick={() => { setPeople((p) => [...p, { ...u, amount: "", locked: false }]); setQuery(""); setResults([]); }}>+ {fullName(u) ? `${fullName(u)} · ` : ""}{u.email}</button>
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
              <span className="min-w-0 flex-1 break-all">{fullName(p) ? `${fullName(p)} · ` : ""}{p.email}{p.locked && <span className="ml-1 text-xs text-yellow">🔒 pago en curso</span>}</span>
              {mode === "custom" && !p.locked ? (
                <DecimalInput className={`${inputClass} !w-28 !py-1.5 text-sm`} aria-label={`Monto de ${p.email}`} value={p.amount} onValueChange={(v) => setPeople((all) => all.map((x) => (x.id === p.id ? { ...x, amount: v } : x)))} placeholder="0" />
              ) : (
                <strong>{preview ? formatMoney(preview[i]!, currency) : "—"}</strong>
              )}
              <button type="button" disabled={p.locked} className="text-muted disabled:opacity-30" aria-label={`Quitar a ${p.email}`} title={p.locked ? "Tiene un pago en curso o saldado: rechazá el pago para poder quitarlo" : undefined} onClick={() => setPeople((all) => all.filter((x) => x.id !== p.id))}>✕</button>
            </li>
          ))}
        </ul>
      )}
      {mode === "custom" && totalNum !== null && people.length > 0 && !preview && <p className="text-xs text-yellow">Los montos deben ser mayores a 0 y no pasar del total.</p>}
      {editing && <p className="text-xs text-muted">Quitar a alguien con un pago pendiente de aprobación requiere rechazar primero ese pago; los pagos ya confirmados no se tocan.</p>}

      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
      <button className={`${primaryBtn} w-full`} type="submit" disabled={busy}>{busy ? "Guardando…" : editing ? "Guardar cambios" : "Crear y avisar a los participantes"}</button>
    </form>
  );
}
