/** Todo se calcula en hora LOCAL del usuario (un gasto de las 23:30 pertenece a ese día, no al siguiente en UTC). */

const pad = (n: number) => String(n).padStart(2, "0");

/** `YYYY-MM-DD` local de un instante ISO. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export interface Month {
  year: number;
  /** 1-12 */
  month: number;
}

export const monthOf = (iso: string): Month => {
  const d = new Date(iso);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
};

export const currentMonth = (now: Date = new Date()): Month => ({ year: now.getFullYear(), month: now.getMonth() + 1 });

export function shiftMonth({ year, month }: Month, delta: number): Month {
  const index = year * 12 + (month - 1) + delta;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

export const isSameMonth = (a: Month, b: Month) => a.year === b.year && a.month === b.month;

/** Primer y último día del mes (`YYYY-MM-DD`), ambos inclusive. */
export function monthDayRange({ year, month }: Month): { from: string; to: string } {
  const last = new Date(year, month, 0).getDate();
  return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(last)}` };
}

export function monthLabel({ year, month }: Month): string {
  return new Intl.DateTimeFormat("es-AR", { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1));
}

/** ISO -> valor de `<input type="datetime-local">` (`YYYY-MM-DDTHH:mm`, hora local). */
export function toLocalInput(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Valor de `datetime-local` (hora local) -> ISO UTC; `null` si está vacío o es inválido. */
export function fromLocalInput(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
