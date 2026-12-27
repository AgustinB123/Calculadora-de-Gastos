/** SQLSTATE del error de Postgres (drizzle lo envuelve en `cause`). */
export function pgCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null; depth++) {
    if ("code" in current && typeof current.code === "string") return current.code;
    current = "cause" in current ? current.cause : undefined;
  }
  return undefined;
}

/** Texto legible de cualquier valor lanzado (Error, ErrorEvent del WebSocket de Neon, string…). */
function messageOf(value: unknown): string {
  if (value instanceof Error && value.message) return value.message;
  if (typeof value === "object" && value !== null) {
    if ("error" in value && value.error instanceof Error && value.error.message) return value.error.message;
    if ("message" in value && typeof value.message === "string" && value.message) return value.message;
    const name = value.constructor?.name;
    // El Pool serverless rechaza con un ErrorEvent sin texto cuando no logra abrir el WebSocket.
    if (name === "ErrorEvent") return "Fallo al abrir la conexión WebSocket con la base de datos";
    if (name && name !== "Object") return name;
  }
  return String(value);
}

function rootMessage(error: unknown): string {
  let current: unknown = error;
  let message = messageOf(error);
  for (let depth = 0; depth < 4 && typeof current === "object" && current !== null && "cause" in current; depth++) {
    current = current.cause;
    if (current !== undefined && current !== null) message = messageOf(current);
  }
  return message;
}

export type DbErrorKind = "schema_outdated" | "db_unreachable" | "unknown";

export interface DbErrorInfo {
  kind: DbErrorKind;
  code?: string;
  /** Mensaje real de Postgres/driver: solo para logs y respuestas de desarrollo. */
  message: string;
  hint?: string;
}

const NETWORK_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN"]);

/** Clasifica un fallo de base de datos para dar un diagnóstico accionable sin filtrar internos en producción. */
export function describeDbError(error: unknown): DbErrorInfo {
  const code = pgCode(error);
  const message = rootMessage(error);
  // 42P01 tabla inexistente · 42703 columna inexistente · 22P02 tipo inválido (p. ej. entity_id uuid con "USD")
  if (code === "42P01" || code === "42703" || code === "22P02") {
    return { kind: "schema_outdated", code, message, hint: "La base de datos no tiene las migraciones aplicadas. Ejecutá `npm run db:migrate` y verificá /api/health?db=1." };
  }
  if ((code && NETWORK_CODES.has(code)) || /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|fetch failed|WebSocket|timeout|ErrorEvent|non-101|network error/i.test(message)) {
    return { kind: "db_unreachable", code, message, hint: "No se pudo conectar a la base de datos. Revisá DATABASE_URL y que el proyecto de Neon esté activo." };
  }
  return { kind: "unknown", code, message };
}
