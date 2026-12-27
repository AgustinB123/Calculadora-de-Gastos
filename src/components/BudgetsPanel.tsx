"use client";

import { useMemo, useState } from "react";
import { BASE_CURRENCY, currentMonth, parseDecimal } from "@/domain";
import { getLocalDb } from "@/offline/db";
import { useBudgetProgress, useCategories } from "@/offline/hooks";
import { removeBudget, setBudget, ValidationError } from "@/offline/repo";
import { BudgetBar } from "./BudgetBar";
import { DecimalInput } from "./DecimalInput";
import { inputClass, labelClass, primaryBtn } from "./ui";

export function BudgetsPanel() {
  const month = useMemo(() => currentMonth(), []);
  const progress = useBudgetProgress(month);
  const categories = useCategories();
  const [scope, setScope] = useState("global");
  const [limit, setLimit] = useState("");
  const [error, setError] = useState<string | null>(null);
  const names = new Map((categories ?? []).map((c) => [c.id, c.name]));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const value = parseDecimal(limit);
    if (value === null) return setError("Ingresá un límite válido");
    try {
      await setBudget(getLocalDb(), scope === "global" ? null : scope, value);
      setLimit("");
    } catch (e) {
      setError(e instanceof ValidationError ? e.message : "No se pudo guardar el presupuesto");
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-lg font-semibold">Presupuestos mensuales</h2>
      <p className="text-sm text-muted">Límites recurrentes en {BASE_CURRENCY}. Avisamos al 80 % y al 100 %. Se guardan en este dispositivo.</p>

      {progress && progress.length > 0 && (
        <ul className="space-y-4">
          {progress.map((p) => (
            <li key={p.categoryId ?? "global"} className="space-y-1">
              <BudgetBar label={p.categoryId === null ? "Total mensual" : (names.get(p.categoryId) ?? "Categoría")} progress={p} />
              <button className="text-xs font-medium text-bad" onClick={() => void removeBudget(getLocalDb(), p.categoryId)}>
                Quitar este presupuesto
              </button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={(e) => void save(e)} className="space-y-3 border-t border-line/60 pt-3">
        <div>
          <label className={labelClass} htmlFor="budget-scope">Aplica a</label>
          <select id="budget-scope" className={inputClass} value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="global">Total mensual (todas las categorías)</option>
            {(categories ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelClass} htmlFor="budget-limit">Límite mensual ({BASE_CURRENCY})</label>
          <DecimalInput id="budget-limit" className={inputClass} placeholder="Ej.: 500000" value={limit} onValueChange={setLimit} />
        </div>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <div className="flex gap-2">
          <button type="submit" className={primaryBtn}>Guardar presupuesto</button>
        </div>
        <p className="text-xs text-muted">Si ya existía uno para ese alcance, se reemplaza.</p>
      </form>
    </section>
  );
}
