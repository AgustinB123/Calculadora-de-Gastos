/**
 * Parsea un número tipeado en formato es-AR.
 *  - Con coma: los puntos son miles y la coma es decimal ("1.670,5" -> 1670.5).
 *  - Sin coma: el punto es decimal ("1671.5" -> 1671.5).
 * Devuelve `null` si no es un número finito o tiene caracteres de más (espacios internos, letras, signos, notación científica).
 */
export function parseDecimal(input: string): number | null {
  const compact = input.trim();
  if (compact === "") return null;
  const normalized = compact.includes(",") ? compact.replace(/\./g, "").replace(",", ".") : compact;
  if (!/^\d*\.?\d+$|^\d+\.$/.test(normalized)) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

/**
 * Sanitiza lo que se escribe en un campo numérico: solo dígitos y UN separador decimal (`,` o `.`).
 * Se usa en `onChange`, por lo que letras, símbolos, espacios y separadores repetidos desaparecen al tipear o pegar.
 */
export function sanitizeDecimalInput(raw: string, maxLength = 24): string {
  let out = "";
  let hasSeparator = false;
  for (const ch of raw) {
    if (ch >= "0" && ch <= "9") out += ch;
    else if ((ch === "," || ch === ".") && !hasSeparator) {
      out += ch;
      hasSeparator = true;
    }
  }
  return out.slice(0, maxLength);
}
