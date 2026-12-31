"use client";

import { useMemo, useState } from "react";
import {
  BASE_CURRENCY,
  currencyInfo,
  currencyLabel,
  type CurrencyCode,
  convertToAll,
  formatMoney,
  formatRate,
  getLastRate,
  parseDecimal,
  type FxOverrides,
} from "@/domain";
import { getLocalDb } from "@/offline/db";
import { useActiveCurrencyCodes, useFxRates } from "@/offline/hooks";
import { saveFxRate } from "@/offline/repo";
import { DecimalInput } from "./DecimalInput";
import { ghostBtn, inputClass, labelClass } from "./ui";

/** Conversor cruzado. Por defecto es solo consulta; guardar una tasa es una acción explícita. */
export function Converter() {
  const rates = useFxRates();
  const codes = useActiveCurrencyCodes();
  const [amount, setAmount] = useState("50");
  const [from, setFrom] = useState<CurrencyCode>("BRL");
  const [draft, setDraft] = useState<Partial<Record<CurrencyCode, string>>>({});

  const overrides = useMemo(() => {
    const out: FxOverrides = {};
    for (const code of codes) {
      const value = parseDecimal(draft[code] ?? "");
      if (code !== BASE_CURRENCY && value !== null && value > 0) out[code] = value;
    }
    return out;
  }, [draft, codes]);

  const parsed = parseDecimal(amount);
  const memory = useMemo(() => rates ?? {}, [rates]);
  const results = useMemo(() => (parsed === null ? null : convertToAll(parsed, from, memory, overrides)), [parsed, from, memory, overrides]);

  if (rates === undefined) return <p className="p-4 text-muted">Cargando…</p>;

  return (
    <section className="space-y-4">
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <div>
          <label className={labelClass} htmlFor="conv-amount">Monto</label>
          <DecimalInput id="conv-amount" className={`${inputClass} text-2xl font-semibold`} value={amount} onValueChange={setAmount} />
        </div>
        <div>
          <label className={labelClass} htmlFor="conv-from">Moneda</label>
          <select id="conv-from" className={`${inputClass} h-[3.4rem]`} value={from} onChange={(e) => setFrom(e.target.value as CurrencyCode)}>
            {codes.map((c) => (
              <option key={c} value={c}>{currencyLabel(c)}</option>
            ))}
          </select>
        </div>
      </div>

      <ul className="space-y-2">
        {codes.map((code) => {
          const result = results?.[code];
          const isBase = code === BASE_CURRENCY;
          const last = getLastRate(memory, code);
          const override = overrides[code];
          return (
            <li key={code} className="rounded-xl border border-line bg-surface p-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-sm text-muted">{currencyInfo(code).flag} {currencyInfo(code).name}</span>
                <span className="text-lg font-semibold">
                  {result === undefined ? "—" : formatMoney(result, code)}
                </span>
              </div>
              {!isBase && (
                <div className="mt-2 flex items-center gap-2">
                  <DecimalInput
                    className={`${inputClass} py-2 text-sm`}
                    aria-label={`Cotización de ${code} en ${BASE_CURRENCY}`}
                    placeholder={last === null ? `1 ${code} = ? ${BASE_CURRENCY}` : `1 ${code} = ${formatRate(last)} ${BASE_CURRENCY}`}
                    value={draft[code] ?? ""}
                    onValueChange={(v) => setDraft((d) => ({ ...d, [code]: v }))}
                  />
                  {override !== undefined && (
                    <button
                      className={ghostBtn}
                      onClick={() => {
                        void saveFxRate(getLocalDb(), code, override).then(() => setDraft((d) => ({ ...d, [code]: "" })));
                      }}
                    >
                      Guardar
                    </button>
                  )}
                </div>
              )}
              {!isBase && last === null && override === undefined && (
                <p className="mt-1 text-xs text-yellow">Sin cotización guardada: cargala para ver esta equivalencia.</p>
              )}
              {override !== undefined && <p className="mt-1 text-xs text-muted">Solo consulta: la cotización guardada no cambia hasta que toques “Guardar”.</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
