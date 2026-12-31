"use client";

import { useMemo, useState } from "react";
import {
  BASE_CURRENCY,
  currencyInfo,
  currencyLabel,
  type CurrencyCode,
  formatDate,
  formatDateTime,
  formatMoney,
  formatRate,
  fromLocalInput,
  getLastRate,
  parseDecimal,
  roundToCurrency,
  toLocalInput,
} from "@/domain";
import { getLocalDb } from "@/offline/db";
import { useActiveCurrencyCodes, useCategories, useFxRates, useSubcategories } from "@/offline/hooks";
import { createCategory, createExpense, createSubcategory, updateExpense, ValidationError } from "@/offline/repo";
import type { Expense } from "@/offline/types";
import { DecimalInput } from "./DecimalInput";
import { NameAdder } from "./NameAdder";
import { ghostBtn, inputClass, labelClass, primaryBtn } from "./ui";

interface Props {
  /** Si se pasa, el formulario edita ese gasto; si no, crea uno nuevo. */
  expense?: Expense;
  onDone: () => void;
}

export function ExpenseForm({ expense, onDone }: Props) {
  const rates = useFxRates();
  const categories = useCategories();
  const currencyCodes = useActiveCurrencyCodes();

  const [amount, setAmount] = useState(expense ? String(expense.amount) : "");
  const [currency, setCurrency] = useState<CurrencyCode>(expense?.currency ?? BASE_CURRENCY);
  const [rate, setRate] = useState(expense && expense.currency !== BASE_CURRENCY ? String(expense.fxToBaseSnapshot) : "");
  // Mientras el usuario no toque la cotización, se muestra la última guardada (aunque llegue después de elegir la moneda).
  const [rateTouched, setRateTouched] = useState(false);
  const [description, setDescription] = useState(expense?.description ?? "");
  const [categoryId, setCategoryId] = useState<string | null>(expense?.categoryId ?? null);
  const [subcategoryId, setSubcategoryId] = useState<string | null>(expense?.subcategoryId ?? null);
  // Alta: `null` = automática (se toma al guardar). Edición: siempre visible y editable.
  const [dateTime, setDateTime] = useState<string | null>(expense ? toLocalInput(expense.spentAt) : null);
  const [addingCategory, setAddingCategory] = useState(false);
  const [addingSub, setAddingSub] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Sin selección explícita se usa la primera categoría disponible.
  const effectiveCategoryId = categoryId ?? categories?.[0]?.id ?? null;
  const subcategories = useSubcategories(effectiveCategoryId);

  const lastRate = getLastRate(rates ?? {}, currency);
  const parsedAmount = parseDecimal(amount);
  const rateShown = rateTouched || rate !== "" ? rate : lastRate === null ? "" : String(lastRate);
  const parsedRate = currency === BASE_CURRENCY ? 1 : parseDecimal(rateShown);
  const preview = useMemo(
    () => (parsedAmount !== null && parsedRate !== null && parsedRate > 0 ? roundToCurrency(parsedAmount * parsedRate, BASE_CURRENCY) : null),
    [parsedAmount, parsedRate],
  );

  function onCurrencyChange(next: CurrencyCode) {
    setCurrency(next);
    setRateTouched(false);
    // Editando: volver a la moneda original restaura la tasa congelada del gasto.
    if (expense && next !== BASE_CURRENCY && next === expense.currency) return setRate(String(expense.fxToBaseSnapshot));
    setRate(""); // se autocompleta con la última cotización guardada (ver `rateShown`)
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (parsedAmount === null) return setError("Ingresá un monto válido");
    if (effectiveCategoryId === null) return setError("Creá o elegí una categoría");
    if (currency !== BASE_CURRENCY && (parsedRate === null || parsedRate <= 0)) {
      return setError(`Ingresá la cotización de ${currency}`);
    }

    setSaving(true);
    try {
      const db = getLocalDb();
      const common = {
        description,
        categoryId: effectiveCategoryId,
        subcategoryId,
        currency,
        amount: parsedAmount,
        rateToBase: parsedRate ?? 1,
      };
      let spentAt: string | null;
      if (expense) spentAt = dateTime === toLocalInput(expense.spentAt) ? expense.spentAt : fromLocalInput(dateTime ?? "");
      else spentAt = dateTime === null ? new Date().toISOString() : fromLocalInput(dateTime);
      if (spentAt === null) {
        setSaving(false);
        return setError("Ingresá una fecha y hora válidas");
      }
      if (expense) await updateExpense(db, expense.id, { ...common, spentAt });
      else await createExpense(db, { ...common, spentAt });
      if (expense) return onDone();
      // Alta rápida: se limpia lo variable y se conserva moneda/categoría/fecha para cargar el siguiente.
      setAmount("");
      setDescription("");
      onDone();
    } catch (e) {
      setError(e instanceof ValidationError ? e.message : "No se pudo guardar el gasto");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <div>
          <label className={labelClass} htmlFor="amount">Monto</label>
          <DecimalInput
            id="amount"
            className={`${inputClass} text-2xl font-semibold`}
            placeholder="0"
            value={amount}
            onValueChange={setAmount}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="currency">Moneda</label>
          <select
            id="currency"
            className={`${inputClass} h-[3.4rem]`}
            value={currency}
            onChange={(e) => onCurrencyChange(e.target.value as CurrencyCode)}
          >
            {/* Una moneda archivada solo aparece al editar un gasto que ya la usaba */}
            {(expense && !currencyCodes.includes(expense.currency) ? [...currencyCodes, expense.currency] : currencyCodes).map((code) => (
              <option key={code} value={code}>{currencyLabel(code)}</option>
            ))}
          </select>
        </div>
      </div>

      {currency !== BASE_CURRENCY && (
        <div>
          <label className={labelClass} htmlFor="rate">
            Cotización (1 {currency} = ? {BASE_CURRENCY})
          </label>
          <DecimalInput
            id="rate"
            className={inputClass}
            placeholder={lastRate === null ? "Cargá la cotización" : String(lastRate)}
            value={rateShown}
            onValueChange={(v) => {
              setRate(v);
              setRateTouched(true);
            }}
          />
          <p className="mt-1 text-xs text-muted">
            {lastRate === null
              ? `Todavía no hay cotización guardada para ${currencyInfo(currency).name}.`
              : `Última usada: ${formatRate(lastRate)}${rates?.[currency] ? ` (${formatDate(rates[currency]!.updatedAt)})` : ""}. Si la cambiás, solo afecta a este gasto y a la memoria futura.`}
          </p>
        </div>
      )}

      {preview !== null && currency !== BASE_CURRENCY && (
        <p className="rounded-xl bg-gold/10 px-3 py-2 text-sm font-medium text-ink">
          ≈ {formatMoney(preview, BASE_CURRENCY)}
        </p>
      )}

      <div>
        <label className={labelClass} htmlFor="description">¿Qué compraste?</label>
        <input
          id="description"
          className={inputClass}
          placeholder="Ej.: almuerzo"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <div>
        <label className={labelClass} htmlFor="category">Categoría</label>
        {categories && categories.length > 0 && (
          <select
            id="category"
            className={inputClass}
            value={effectiveCategoryId ?? ""}
            onChange={(e) => {
              setCategoryId(e.target.value);
              setSubcategoryId(null);
            }}
          >
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        )}
        {addingCategory || (categories && categories.length === 0) ? (
          <NameAdder
            placeholder="Nueva categoría"
            onCancel={() => setAddingCategory(false)}
            onAdd={async (name) => {
              const created = await createCategory(getLocalDb(), name);
              setCategoryId(created.id);
              setSubcategoryId(null);
              setAddingCategory(false);
            }}
          />
        ) : (
          <button type="button" className="mt-1 text-sm font-medium text-gold" onClick={() => setAddingCategory(true)}>
            + Nueva categoría
          </button>
        )}
      </div>

      {effectiveCategoryId !== null && (
        <div>
          <label className={labelClass} htmlFor="subcategory">Detalle (opcional)</label>
          {subcategories && subcategories.length > 0 && (
            <select
              id="subcategory"
              className={inputClass}
              value={subcategoryId ?? ""}
              onChange={(e) => setSubcategoryId(e.target.value || null)}
            >
              <option value="">Sin detalle</option>
              {subcategories.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          )}
          {addingSub ? (
            <NameAdder
              placeholder="Nuevo detalle"
              onCancel={() => setAddingSub(false)}
              onAdd={async (name) => {
                const created = await createSubcategory(getLocalDb(), effectiveCategoryId, name);
                setSubcategoryId(created.id);
                setAddingSub(false);
              }}
            />
          ) : (
            <button type="button" className="mt-1 text-sm font-medium text-gold" onClick={() => setAddingSub(true)}>
              + Nuevo detalle
            </button>
          )}
        </div>
      )}

      <div>
        {dateTime === null ? (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2.5 text-sm">
            <span className="text-muted">
              Fecha y hora: <strong className="font-semibold text-ink">automáticas</strong> (al guardar)
            </span>
            <button type="button" className="font-semibold text-gold" onClick={() => setDateTime(toLocalInput(new Date().toISOString()))}>
              Cambiar
            </button>
          </div>
        ) : (
          <>
            <label className={labelClass} htmlFor="datetime">Fecha y hora</label>
            <input id="datetime" type="datetime-local" className={inputClass} value={dateTime} onChange={(e) => setDateTime(e.target.value)} />
            {!expense && (
              <button type="button" className="mt-1 text-sm font-semibold text-gold" onClick={() => setDateTime(null)}>
                Usar fecha y hora automáticas
              </button>
            )}
            {expense && <p className="mt-1 text-xs text-muted">Registrado originalmente: {formatDateTime(expense.spentAt)}</p>}
          </>
        )}
      </div>

      {error && <p role="alert" className="rounded-xl bg-bad-bg px-3 py-2 text-sm text-bad">{error}</p>}

      <div className="flex gap-2">
        <button type="submit" className={`${primaryBtn} flex-1`} disabled={saving}>
          {expense ? "Guardar cambios" : "Guardar gasto"}
        </button>
        {expense && (
          <button type="button" className={ghostBtn} onClick={onDone}>
            Cancelar
          </button>
        )}
      </div>
    </form>
  );
}
