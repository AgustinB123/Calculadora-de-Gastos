import { localDay, toLocalInput } from "./period";
import type { ReportExpense } from "./reports";

/**
 * Celdas de texto que empiezan con = + - @ (o tab/CR) las interpreta Excel/Sheets como fórmulas
 * ("CSV injection"). Se neutralizan con un apóstrofo inicial.
 */
export function sanitizeCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function escapeCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(escapeCell).join(",")).join("\r\n") + "\r\n";
}

export interface CsvExpense extends ReportExpense {
  id: string;
  fxToBaseSnapshot: number;
}

export const CSV_HEADER = ["fecha", "hora", "descripcion", "categoria", "detalle", "moneda", "monto", "cotizacion", "monto_ars", "id"] as const;

/** Importes con punto decimal y sin separador de miles (legible por máquinas); la cotización es la congelada del gasto. */
export function expensesToCsv(
  expenses: readonly CsvExpense[],
  names: { category: ReadonlyMap<string, string>; subcategory: ReadonlyMap<string, string> },
): string {
  const rows = expenses.map((e) => [
    localDay(e.spentAt),
    toLocalInput(e.spentAt).slice(11),
    sanitizeCell(e.description),
    sanitizeCell(names.category.get(e.categoryId) ?? ""),
    sanitizeCell(e.subcategoryId ? (names.subcategory.get(e.subcategoryId) ?? "") : ""),
    e.currency,
    String(e.amount),
    String(e.fxToBaseSnapshot),
    String(e.baseAmountSnapshot),
    e.id,
  ]);
  return toCsv([[...CSV_HEADER], ...rows]);
}
