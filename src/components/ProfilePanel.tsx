"use client";

import { useEffect, useState } from "react";
import { MIN_PASSWORD_LENGTH, isWeakPassword } from "@/auth/password-policy";
import { applyEmailChange } from "@/offline/session";
import { ghostBtn, inputClass, labelClass } from "./ui";

interface Profile {
  email: string;
  firstName: string;
  lastName: string;
  emailLocked: boolean;
}

const ERRORS: Record<string, string> = {
  wrong_password: "La contraseña actual no es correcta.",
  email_taken: "Ese correo ya está en uso por otra cuenta.",
  email_reserved: "Ese correo está reservado y no se puede usar.",
  email_locked: "El correo de esta cuenta no se puede cambiar.",
  invalid_input: "Revisá los datos: el correo debe ser válido y los nombres solo llevan letras (hasta 40).",
  weak_password: `La contraseña nueva debe tener entre ${MIN_PASSWORD_LENGTH} y 128 caracteres y no ser igual al correo.`,
  rate_limited: "Demasiados intentos. Esperá unos minutos.",
  unauthorized: "Tu sesión venció: volvé a iniciar sesión.",
};

async function call<T>(path: string, init: RequestInit = {}): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  try {
    const r = await fetch(path, { credentials: "same-origin", cache: "no-store", ...init, headers: { "content-type": "application/json", ...init.headers } });
    const body = (await r.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>;
    return r.ok ? { ok: true, value: body as T } : { ok: false, message: ERRORS[body.error ?? ""] ?? "No se pudo completar la operación." };
  } catch {
    return { ok: false, message: "Sin conexión: el perfil necesita internet." };
  }
}

type Msg = { kind: "ok" | "error"; text: string } | null;
const Message = ({ m }: { m: Msg }) => (m ? <p role={m.kind === "error" ? "alert" : "status"} className={`rounded-xl px-3 py-2 text-sm ${m.kind === "error" ? "bg-bad-bg text-bad" : "bg-ok-bg text-ok"}`}>{m.text}</p> : null);

/** Perfil: nombre y apellido, correo y contraseña. Online: los cambios los valida el servidor. */
export function ProfilePanel() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [email, setEmail] = useState("");
  const [emailPass, setEmailPass] = useState("");
  const [curPass, setCurPass] = useState("");
  const [newPass, setNewPass] = useState("");
  const [nameMsg, setNameMsg] = useState<Msg>(null);
  const [emailMsg, setEmailMsg] = useState<Msg>(null);
  const [passMsg, setPassMsg] = useState<Msg>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void call<Profile>("/api/account").then((r) => {
      if (!live) return;
      if (!r.ok) return setLoadError(r.message);
      setProfile(r.value);
      setFirst(r.value.firstName === "-" ? "" : r.value.firstName);
      setLast(r.value.lastName === "-" ? "" : r.value.lastName);
      setEmail(r.value.email);
    });
    return () => {
      live = false;
    };
  }, []);

  if (!profile) return <section className="rounded-xl border border-line bg-surface p-4 text-sm text-muted">{loadError ?? "Cargando perfil…"}</section>;

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    const r = await call<Profile>("/api/account", { method: "PATCH", body: JSON.stringify({ firstName: first, lastName: last }) });
    if (r.ok) setProfile(r.value);
    setNameMsg(r.ok ? { kind: "ok", text: "Nombre guardado. Así te van a ver al buscarte." } : { kind: "error", text: r.message });
  }

  async function saveEmail(e: React.FormEvent) {
    e.preventDefault();
    const r = await call<{ email: string; changed: boolean }>("/api/account/email", { method: "POST", body: JSON.stringify({ email, currentPassword: emailPass }) });
    if (!r.ok) return setEmailMsg({ kind: "error", text: r.message });
    setEmailPass("");
    if (r.value.changed) {
      applyEmailChange(r.value.email);
      setProfile((p) => (p ? { ...p, email: r.value.email } : p));
      setEmailMsg({ kind: "ok", text: "Correo actualizado. Tus amigos y gastos compartidos ya lo ven con el correo nuevo. Si querés, podés volver a poner el anterior cuando quieras." });
    } else setEmailMsg({ kind: "ok", text: "Ese ya es tu correo." });
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    const r = await call<{ sessionsRevoked: number }>("/api/account/password", { method: "POST", body: JSON.stringify({ currentPassword: curPass, newPassword: newPass }) });
    if (!r.ok) return setPassMsg({ kind: "error", text: r.message });
    setCurPass("");
    setNewPass("");
    setPassMsg({ kind: "ok", text: r.value.sessionsRevoked > 0 ? `Contraseña cambiada. Se cerró la sesión en ${r.value.sessionsRevoked} otro(s) dispositivo(s).` : "Contraseña cambiada." });
  }

  return (
    <section className="space-y-5 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-lg font-semibold">Mi perfil</h2>

      <form onSubmit={saveName} className="space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className={labelClass} htmlFor="pf-first">Nombre</label>
            <input id="pf-first" className={inputClass} maxLength={40} autoComplete="given-name" placeholder="-" value={first} onChange={(e) => setFirst(e.target.value)} />
          </div>
          <div>
            <label className={labelClass} htmlFor="pf-last">Apellido</label>
            <input id="pf-last" className={inputClass} maxLength={40} autoComplete="family-name" placeholder="-" value={last} onChange={(e) => setLast(e.target.value)} />
          </div>
        </div>
        <p className="text-xs text-muted">Tus amigos pueden encontrarte por nombre, apellido o correo. Mientras esté vacío se muestra “-”.</p>
        <button className={ghostBtn} type="submit">Guardar nombre</button>
        <Message m={nameMsg} />
      </form>

      <form onSubmit={saveEmail} className="space-y-2 border-t border-line pt-4">
        <label className={labelClass} htmlFor="pf-email">Correo</label>
        <input id="pf-email" type="email" autoComplete="email" maxLength={254} className={inputClass} value={email} disabled={profile.emailLocked} onChange={(e) => setEmail(e.target.value)} />
        {profile.emailLocked ? (
          <p className="text-xs text-muted">El correo de esta cuenta no se puede cambiar.</p>
        ) : (
          <>
            <label className={labelClass} htmlFor="pf-email-pass">Contraseña actual (para confirmar)</label>
            <input id="pf-email-pass" type="password" autoComplete="current-password" className={inputClass} value={emailPass} onChange={(e) => setEmailPass(e.target.value)} />
            <button className={ghostBtn} type="submit" disabled={!emailPass || email.trim().toLowerCase() === profile.email}>Cambiar correo</button>
          </>
        )}
        <Message m={emailMsg} />
      </form>

      <form onSubmit={savePassword} className="space-y-2 border-t border-line pt-4">
        <label className={labelClass} htmlFor="pf-cur">Contraseña actual</label>
        <input id="pf-cur" type="password" autoComplete="current-password" className={inputClass} value={curPass} onChange={(e) => setCurPass(e.target.value)} />
        <label className={labelClass} htmlFor="pf-new">Contraseña nueva</label>
        <input id="pf-new" type="password" autoComplete="new-password" maxLength={128} className={inputClass} value={newPass} onChange={(e) => setNewPass(e.target.value)} />
        {newPass && isWeakPassword(newPass) && <p className="text-xs text-yellow">Contraseña débil: se permite, pero conviene una más larga.</p>}
        <button className={ghostBtn} type="submit" disabled={!curPass || newPass.length < MIN_PASSWORD_LENGTH}>Cambiar contraseña</button>
        <Message m={passMsg} />
      </form>
    </section>
  );
}
