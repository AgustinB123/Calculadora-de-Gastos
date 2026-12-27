export interface AuthConfig {
  /** Se usa para firmar (HMAC) las claves del limitador, así no se guardan IPs ni correos en claro. */
  secret: string;
  production: boolean;
  cookieName: string;
}

export type AuthConfigResult = { ok: true; config: AuthConfig } | { ok: false; reason: string };

const DEV_SECRET = "dev-only-insecure-secret-do-not-use-in-production";
export const MIN_SECRET_LENGTH = 32;

/**
 * Configuración de autenticación desde variables de entorno.
 * Falla cerrado en producción: sin `AUTH_SECRET` (>= 32 caracteres) la autenticación no funciona.
 */
export function loadAuthConfig(env: Record<string, string | undefined> = process.env): AuthConfigResult {
  const production = env.NODE_ENV === "production";
  const secret = env.AUTH_SECRET?.trim() ?? "";
  if (production && secret.length < MIN_SECRET_LENGTH) {
    return { ok: false, reason: `AUTH_SECRET debe tener al menos ${MIN_SECRET_LENGTH} caracteres` };
  }
  return {
    ok: true,
    config: {
      secret: secret.length >= MIN_SECRET_LENGTH ? secret : DEV_SECRET,
      production,
      // El prefijo __Host- exige Secure, Path=/ y ningún Domain: la cookie no se puede fijar desde un subdominio.
      cookieName: production ? "__Host-gs_session" : "gs_session",
    },
  };
}
