import { BASE_CURRENCY, MAX_AMOUNT, MAX_BASE_AMOUNT, MAX_RATE, MIN_RATE, roundToCurrency, type CurrencyCode } from "./currency";
import type { FxSnapshot } from "./types";

/**
 * Congela monto + tasa del momento. Es inmutable por diseño: futuras variaciones
 * de `fx_rates` no deben modificar gastos ya registrados.
 */
export function buildFxSnapshot(amount: number, currency: CurrencyCode, rateToBase: number): FxSnapshot {
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT) throw new RangeError("amount inválido");
  if (currency !== BASE_CURRENCY && (!Number.isFinite(rateToBase) || rateToBase < MIN_RATE || rateToBase > MAX_RATE)) {
    throw new RangeError("rateToBase inválida");
  }

  const rate = currency === BASE_CURRENCY ? 1 : rateToBase;
  const base = roundToCurrency(amount * rate, BASE_CURRENCY);
  if (base > MAX_BASE_AMOUNT) throw new RangeError("El monto convertido es demasiado grande");
  return {
    currency,
    fxToBaseSnapshot: rate,
    baseAmountSnapshot: base,
  };
}

export interface ExpenseEdit {
  amount?: number;
  currency?: CurrencyCode;
  /** Tasa explícita (p. ej. el usuario corrigió 1670 -> 1671). */
  rateToBase?: number;
}

/**
 * Re-snapshot al editar un gasto:
 *  - solo cambia el monto  -> conserva la tasa original del gasto (no se "actualiza" a la de hoy);
 *  - llega `rateToBase`    -> usa esa tasa;
 *  - cambia la moneda      -> exige `rateToBase` (la tasa vieja no aplica a otra moneda), salvo ARS (tasa 1).
 */
export function resnapshotOnEdit(
  current: FxSnapshot & { amount: number },
  edit: ExpenseEdit,
): FxSnapshot & { amount: number } {
  const currency = edit.currency ?? current.currency;
  const amount = edit.amount ?? current.amount;

  let rate: number;
  if (edit.rateToBase !== undefined) {
    rate = edit.rateToBase;
  } else if (currency === BASE_CURRENCY) {
    rate = 1;
  } else if (currency !== current.currency) {
    throw new RangeError("Al cambiar la moneda hay que indicar la cotización");
  } else {
    rate = current.fxToBaseSnapshot;
  }

  return { ...buildFxSnapshot(amount, currency, rate), amount };
}

/** El monto en ARS debe ser monto × cotización (tolerancia de 1 centavo por redondeo). */
export function isSnapshotConsistent(amount: number, fxToBase: number, baseAmount: number): boolean {
  return Math.abs(amount * fxToBase - baseAmount) <= 0.01;
}
