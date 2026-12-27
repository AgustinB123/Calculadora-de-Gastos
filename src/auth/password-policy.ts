// Sin dependencias de Node: lo usan tanto el servidor como el formulario del navegador.
export const MIN_PASSWORD_LENGTH = 4;
export const MAX_PASSWORD_LENGTH = 128;
/** Por debajo de este largo (o con una clave muy común) la UI muestra una advertencia de seguridad baja. */
export const RECOMMENDED_PASSWORD_LENGTH = 10;

export type PasswordProblem = "too_short" | "too_long" | "same_as_email";
const COMMON = new Set(["1234", "12345", "123456", "1234567", "12345678", "123456789", "1234567890", "0000", "1111", "password", "contraseña", "qwerty", "abc123"]);

/** Solo rechaza lo inutilizable; la fortaleza se advierte (ver `isWeakPassword`) pero no se exige. */
export function checkPasswordPolicy(password: string, email: string): PasswordProblem | null {
  if (password.length < MIN_PASSWORD_LENGTH) return "too_short";
  if (password.length > MAX_PASSWORD_LENGTH) return "too_long";
  if (password.toLowerCase() === email.toLowerCase()) return "same_as_email";
  return null;
}

/** true si la contraseña es corta o muy común: se permite, pero la UI avisa que es insegura. */
export function isWeakPassword(password: string): boolean {
  return password.length < RECOMMENDED_PASSWORD_LENGTH || COMMON.has(password.toLowerCase()) || /^(.)\1+$/.test(password);
}
