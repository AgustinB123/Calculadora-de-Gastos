export const ADMIN_USER: string;
export const DEFAULT_ADMIN_PASSWORD: string;
export function hashPassword(password: string): Promise<string>;
export function ensureAdmin(query: (text: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>, password?: string): Promise<"created" | "promoted" | "unchanged">;
