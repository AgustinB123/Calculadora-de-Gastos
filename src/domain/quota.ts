/** Cuenta propietaria: única que reclama los datos legacy y no tiene tope de gastos. */
export const OWNER_EMAIL = "agustinbrites@gmail.com";

/** Máximo de gastos activos (no borrados) por usuario común. La fuente de verdad es el servidor. */
export const FREE_EXPENSE_LIMIT = 200;

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

export const isOwnerEmail = (email: string): boolean => normalizeEmail(email) === OWNER_EMAIL;

/** Tope de gastos activos para ese correo; `null` = sin límite. */
export function expenseLimitFor(email: string): number | null {
  return isOwnerEmail(email) ? null : FREE_EXPENSE_LIMIT;
}

export interface Quota {
  used: number;
  /** `null` = sin límite. */
  limit: number | null;
}

export const quotaExceededMessage = (limit: number) => `Límite de ${limit} gastos alcanzado. Borrá alguno para poder cargar más.`;
