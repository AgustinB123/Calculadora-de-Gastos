"use client";

import { useState } from "react";
import { currencyInfo } from "@/domain";
import { getLocalDb } from "@/offline/db";
import { useCustomCurrencies } from "@/offline/hooks";
import { archiveCustomCurrency, createCustomCurrency, suggestCurrencyCode, ValidationError } from "@/offline/repo";
import { ghostBtn, inputClass, labelClass, primaryBtn } from "./ui";

/** Banderas e íconos sugeridos (se puede escribir cualquier emoji en el campo). */
const FLAGS = ["💵", "💶", "💷", "💴", "🪙", "💰", "🏦", "💳", "🇺🇸", "🇪🇺", "🇧🇷", "🇦🇷", "🇵🇾", "🇺🇾", "🇨🇱", "🇧🇴", "🇵🇪", "🇨🇴", "🇲🇽", "🇬🇧", "🇨🇳", "🇯🇵", "₿", "🌎"];

export function CurrenciesPanel() {
  const list = useCustomCurrencies();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [codeTouched, setCodeTouched] = useState(false);
  const [symbol, setSymbol] = useState("$");
  const [flag, setFlag] = useState("💵");
  const [decimals, setDecimals] = useState(2);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);

  const shownCode = codeTouched ? code : suggestCurrencyCode(name || "");
  const active = (list ?? []).filter((c) => c.deletedAt === null);
  const archived = (list ?? []).filter((c) => c.deletedAt !== null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await createCustomCurrency(getLocalDb(), { code: shownCode, name, symbol, flag, decimals });
      setName("");
      setCode("");
      setCodeTouched(false);
    } catch (err) {
      setError(err instanceof ValidationError ? err.message : "No se pudo guardar la moneda.");
    }
  }

  return (
    <section className="space-y-4">
      <form onSubmit={submit} className="space-y-3 rounded-xl border border-line bg-surface p-4">
        <h3 className="font-semibold">Nueva moneda personalizada</h3>
        <p className="text-xs text-muted">Por ejemplo “Dólar físico” o “Dólar blue”. Después la elegís al cargar gastos y se guarda su última cotización.</p>
        <div>
          <label className={labelClass} htmlFor="cur-name">Nombre</label>
          <input id="cur-name" className={inputClass} maxLength={40} placeholder="Dólar físico" value={name} onChange={(e) => setName(e.target.value)} required />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={labelClass} htmlFor="cur-code">Código interno</label>
            <input id="cur-code" className={`${inputClass} uppercase`} maxLength={10} value={shownCode} onChange={(e) => { setCode(e.target.value.toUpperCase()); setCodeTouched(true); }} required />
          </div>
          <div>
            <label className={labelClass} htmlFor="cur-symbol">Símbolo</label>
            <input id="cur-symbol" className={inputClass} maxLength={6} value={symbol} onChange={(e) => setSymbol(e.target.value)} required />
          </div>
        </div>
        <div>
          <label className={labelClass} htmlFor="cur-flag">Bandera o ícono</label>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Elegir bandera o ícono">
            {FLAGS.map((f) => (
              <button key={f} type="button" aria-pressed={flag === f} onClick={() => setFlag(f)} className={`h-10 w-10 rounded-xl border text-xl ${flag === f ? "border-gold bg-gold/15" : "border-line bg-surface-2"}`}>{f}</button>
            ))}
          </div>
          <input id="cur-flag" className={`${inputClass} mt-2`} maxLength={16} aria-label="Otro emoji" placeholder="O escribí/pegá otro emoji" value={flag} onChange={(e) => setFlag(e.target.value)} />
        </div>
        <div>
          <label className={labelClass} htmlFor="cur-dec">Decimales</label>
          <select id="cur-dec" className={inputClass} value={decimals} onChange={(e) => setDecimals(Number(e.target.value))}>
            <option value={2}>2 (centavos)</option>
            <option value={0}>0 (sin decimales)</option>
          </select>
        </div>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <button className={`${primaryBtn} w-full`} type="submit">Crear moneda</button>
      </form>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-muted">Mis monedas</h3>
        {active.length === 0 && <p className="text-sm text-muted">Todavía no creaste monedas personalizadas.</p>}
        {active.map((c) => (
          <div key={c.code} className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface p-3">
            <div className="min-w-0">
              <div className="truncate font-medium">{c.flag} {c.name}</div>
              <div className="text-xs text-muted">{c.code} · {c.symbol} · {currencyInfo(c.code).decimals} decimales</div>
            </div>
            {confirm === c.code ? (
              <div className="flex gap-1">
                <button className={`${ghostBtn} text-bad`} onClick={() => void archiveCustomCurrency(getLocalDb(), c.code).then(() => setConfirm(null))}>Eliminar</button>
                <button className={ghostBtn} onClick={() => setConfirm(null)}>Cancelar</button>
              </div>
            ) : (
              <button className={ghostBtn} onClick={() => setConfirm(c.code)}>Eliminar</button>
            )}
          </div>
        ))}
        {confirm && <p className="text-xs text-muted">Se archiva: tus gastos anteriores en esta moneda se conservan tal cual (con su cotización de ese día), solo deja de ofrecerse para gastos nuevos.</p>}
      </div>

      {archived.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-muted">Archivadas</h3>
          {archived.map((c) => (
            <div key={c.code} className="flex items-center justify-between gap-2 rounded-xl border border-line/60 bg-surface/60 p-3 text-muted">
              <span className="truncate">{c.flag} {c.name} · {c.code}</span>
              <button className={ghostBtn} onClick={() => void createCustomCurrency(getLocalDb(), c).catch(() => undefined)}>Reactivar</button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
