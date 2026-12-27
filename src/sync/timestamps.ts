const PG_TS = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d{1,9})?(Z|[+-]\d{2}(?::?\d{2})?)$/;

/**
 * Normaliza a ISO-8601 UTC (`2026-01-01T00:00:00.000Z`).
 * Acepta tanto ISO como el formato de Postgres (`2026-01-01 00:00:00+00`, `...+05:30`, `...-0300`, con microsegundos).
 * Exige zona horaria explícita; devuelve `null` si no es una fecha válida.
 */
export function toIsoTimestamp(value: string): string | null {
  const m = PG_TS.exec(value.trim());
  if (!m) return null;
  const [, date, time, fraction = "", zone = ""] = m;
  let offset = zone;
  if (offset !== "Z") {
    const digits = offset.slice(1).replace(":", "");
    offset = `${offset[0]}${digits.slice(0, 2)}:${digits.slice(2, 4) || "00"}`;
  }
  // Date solo admite hasta ms de forma portable: se recortan los microsegundos.
  const ms = (fraction + "000").slice(0, 4);
  const parsed = new Date(`${date}T${time}${ms === "000" ? "" : ms}${offset}`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}
