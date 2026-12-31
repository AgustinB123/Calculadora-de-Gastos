"use client";

import { useState } from "react";
import { MIN_PASSWORD_LENGTH, RECOMMENDED_PASSWORD_LENGTH, isWeakPassword } from "@/auth/password-policy";
import { wipeLocalData } from "@/offline/account";
import { useSession } from "@/offline/hooks";
import { authenticate, logout, type AuthMode } from "@/offline/session";
import { ghostBtn, inputClass, labelClass, primaryBtn } from "./ui";

export function AccountPanel() {
  const session = useSession();
  const [mode, setMode] = useState<AuthMode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    setConflict(null);
    const result = await authenticate(mode, email, password);
    setBusy(false);
    if (result.ok) {
      setPassword("");
      setMode("login"); // si luego cierra sesión, el formulario vuelve a "Iniciar sesión"
      setMessage({
        kind: "ok",
        text: result.claimedLegacy ? "Cuenta creada. Se asociaron a tu cuenta los datos que ya estaban en el servidor." : "Sesión iniciada. Se traen tus gastos desde la nube.",
      });
    } else {
      setMessage({ kind: "error", text: result.message });
      setConflict(result.conflict ?? null);
    }
  }

  if (session.status === "user" || session.status === "restoring" || (session.status === "offline" && session.email)) {
    const email = session.email;
    return (
      <section className="rounded-xl border border-line bg-surface p-4">
        <div className="text-sm text-muted">Cuenta</div>
        <div className="break-all font-medium">{email}</div>
        {session.status === "offline" && <p className="mt-1 text-xs text-muted">Sin conexión con el servidor: la app sigue funcionando y sincroniza al volver.</p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <button className={ghostBtn} onClick={() => void logout()}>Cerrar sesión</button>
          <button className={ghostBtn} onClick={() => setConfirmWipe(true)}>Cerrar sesión y borrar datos de este dispositivo</button>
        </div>
        {confirmWipe && (
          <div className="mt-3 rounded-lg border border-bad/40 bg-bad-bg p-3 text-sm text-bad" role="alertdialog" aria-label="Confirmar borrado de datos locales">
            Se borran los gastos de <strong>este dispositivo</strong>. Lo que ya se sincronizó sigue en tu cuenta y vuelve al entrar; lo pendiente de enviar se pierde.
            <div className="mt-2 flex gap-2">
              <button
                className={ghostBtn}
                onClick={() => {
                  setConfirmWipe(false);
                  void logout().then(() => wipeLocalData());
                }}
              >
                Sí, borrar y salir
              </button>
              <button className={ghostBtn} onClick={() => setConfirmWipe(false)}>Cancelar</button>
            </div>
          </div>
        )}
      </section>
    );
  }

  return (
    <form className="rounded-xl border border-line bg-surface p-4" onSubmit={submit}>
      <div className="font-medium">{mode === "login" ? "Iniciar sesión" : "Crear cuenta"}</div>
      <p className="mt-1 text-xs text-muted">
        La app funciona sin cuenta. Con cuenta, tus gastos se respaldan y quedan aislados de los de otras personas.
      </p>
      <label className={`${labelClass} mt-3`} htmlFor="auth-email">{mode === "login" ? "Correo o usuario" : "Correo"}</label>
      <input id="auth-email" type={mode === "login" ? "text" : "email"} inputMode="email" autoComplete={mode === "login" ? "username" : "email"} autoCapitalize="none" spellCheck={false} required maxLength={254} className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} />
      <label className={`${labelClass} mt-3`} htmlFor="auth-pass">Contraseña</label>
      <input
        id="auth-pass"
        type="password"
        autoComplete={mode === "login" ? "current-password" : "new-password"}
        required
        minLength={mode === "register" ? MIN_PASSWORD_LENGTH : undefined}
        maxLength={128}
        className={inputClass}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      {mode === "register" && (
        <>
          <p className="mt-1 text-xs text-muted">Mínimo {MIN_PASSWORD_LENGTH} caracteres.</p>
          {password.length > 0 && isWeakPassword(password) && (
            <p className="mt-1 text-xs font-medium text-bad" role="alert">
              ⚠ Seguridad baja: una contraseña corta o común es fácil de adivinar y pone tus gastos en riesgo. Se permite, pero te recomendamos {RECOMMENDED_PASSWORD_LENGTH} caracteres o más.
            </p>
          )}
        </>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="submit" className={primaryBtn} disabled={busy}>
          {busy ? "Un momento…" : mode === "login" ? "Entrar" : "Crear cuenta"}
        </button>
        <button type="button" className="text-sm text-muted underline" onClick={() => { setMode(mode === "login" ? "register" : "login"); setMessage(null); }}>
          {mode === "login" ? "No tengo cuenta" : "Ya tengo cuenta"}
        </button>
      </div>
      {message && (
        <p className={`mt-3 text-sm ${message.kind === "error" ? "text-bad" : "text-ok"}`} role="status">
          {message.text}
        </p>
      )}
      {conflict && (
        <button
          type="button"
          className={`${ghostBtn} mt-2`}
          onClick={() => void wipeLocalData().then(() => { setConflict(null); setMessage({ kind: "ok", text: "Datos de este dispositivo borrados. Ya podés iniciar sesión con otra cuenta." }); })}
        >
          Borrar los datos de este dispositivo
        </button>
      )}
    </form>
  );
}
