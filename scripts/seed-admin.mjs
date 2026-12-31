// Siembra idempotente de la cuenta administradora. Se ejecuta después de las migraciones (`npm run db:migrate`).
//  - Usuario: "admin". Contraseña inicial: ADMIN_INITIAL_PASSWORD o, si no está definida, "1234" (se guarda con scrypt).
//  - Si la cuenta ya existe NO se toca su contraseña (no pisa una que ya cambiaste); solo se asegura role = 'admin'.
import { randomBytes, randomUUID, scrypt as scryptCb } from "node:crypto";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const ADMIN_USER = "admin";
export const DEFAULT_ADMIN_PASSWORD = "1234";

const scrypt = promisify(scryptCb);
// Mismos parámetros y formato que src/auth/password.ts: `scrypt$N$r$p$salt$hash`.
const N = 2 ** 15, R = 8, P = 1, KEYLEN = 64;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = await scrypt(password.normalize("NFKC"), salt, KEYLEN, { N, r: R, p: P, maxmem: 128 * N * R * 2 });
  return ["scrypt", N, R, P, salt.toString("base64"), hash.toString("base64")].join("$");
}

/** `query(text, params)` devuelve `{ rows }` (pg / PGlite / Neon Pool). Devuelve "created" | "promoted" | "unchanged". */
export async function ensureAdmin(query, password = DEFAULT_ADMIN_PASSWORD) {
  const found = await query("select id, role from users where email = $1", [ADMIN_USER]);
  const existing = found.rows[0];
  if (existing) {
    if (existing.role === "admin") return "unchanged";
    await query("update users set role = 'admin' where id = $1", [existing.id]);
    return "promoted";
  }
  const hash = await hashPassword(password);
  // ON CONFLICT: si dos siembras corren a la vez, la segunda no duplica ni falla.
  const inserted = await query(
    "insert into users (id, email, password_hash, role, display_name) values ($1, $2, $3, 'admin', 'Administrador') on conflict (email) do nothing returning id",
    [randomUUID(), ADMIN_USER, hash],
  );
  return inserted.rows.length > 0 ? "created" : "unchanged";
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    for (const file of [".env.local", ".env"]) {
      try {
        process.loadEnvFile(file);
      } catch {
        // sin archivo: se usa el entorno
      }
    }
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL vacía: definila en .env.local o .env.");
  const { Pool } = await import("@neondatabase/serverless");
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const result = await ensureAdmin((text, params) => pool.query(text, params), process.env.ADMIN_INITIAL_PASSWORD || DEFAULT_ADMIN_PASSWORD);
    const messages = { created: "cuenta admin creada", promoted: "la cuenta admin ya existía: se aseguró su rol", unchanged: "la cuenta admin ya existe: sin cambios" };
    console.log(`[seed-admin] ${messages[result]}`);
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error("[seed-admin] falló:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
