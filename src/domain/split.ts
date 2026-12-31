import { roundToCurrency, type CurrencyCode } from "./currency";

const toMinor = (amount: number, decimals: number) => Math.round((amount + Number.EPSILON) * 10 ** decimals);
const fromMinor = (minor: number, decimals: number) => minor / 10 ** decimals;

/**
 * Reparte `total` en `parts` partes iguales sin perder ni inventar centavos: el resto se reparte de a una unidad mínima
 * a las primeras partes (6,00 entre 4 = 1,50 ×4; 10,00 entre 3 = 3,34 · 3,33 · 3,33). La suma es siempre `total`.
 */
export function splitEqual(total: number, parts: number, decimals: number): number[] {
  if (!Number.isInteger(parts) || parts < 1) throw new RangeError("Se necesita al menos una parte");
  if (!Number.isFinite(total) || total <= 0) throw new RangeError("El total debe ser mayor a 0");
  const minor = toMinor(total, decimals);
  const base = Math.floor(minor / parts);
  const remainder = minor - base * parts;
  return Array.from({ length: parts }, (_, i) => fromMinor(base + (i < remainder ? 1 : 0), decimals));
}

export interface SplitResult {
  /** Lo que debe cada participante, en el mismo orden que la entrada. */
  shares: number[];
  /** Lo que se queda el creador (parte propia). 0 si no participa. */
  creatorShare: number;
}

/**
 * División en partes iguales entre los participantes, con o sin el creador incluido.
 * Incluyéndolo, el creador absorbe la parte más chica (el resto de centavos lo pagan los demás).
 */
export function divideEqually(total: number, participants: number, includeCreator: boolean, currency: CurrencyCode, decimals: number): SplitResult {
  void currency;
  if (participants < 1) throw new RangeError("Elegí al menos un participante");
  const parts = splitEqual(total, participants + (includeCreator ? 1 : 0), decimals);
  return includeCreator ? { shares: parts.slice(0, participants), creatorShare: parts[participants]! } : { shares: parts, creatorShare: 0 };
}

/** Montos personalizados: cada uno > 0 y la suma no puede superar el total (lo que sobra es del creador). */
export function divideCustom(total: number, amounts: readonly number[], currency: CurrencyCode): SplitResult {
  if (amounts.length < 1) throw new RangeError("Elegí al menos un participante");
  const shares = amounts.map((a) => {
    if (!Number.isFinite(a) || a <= 0) throw new RangeError("Cada monto debe ser mayor a 0");
    return roundToCurrency(a, currency);
  });
  const sum = roundToCurrency(
    shares.reduce((acc, a) => acc + a, 0),
    currency,
  );
  if (sum > total + 1e-9) throw new RangeError("Los montos suman más que el total del gasto");
  return { shares, creatorShare: roundToCurrency(total - sum, currency) };
}
