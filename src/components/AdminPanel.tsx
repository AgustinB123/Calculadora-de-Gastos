"use client";

import { useCallback, useEffect, useState } from "react";
import { MIN_PASSWORD_LENGTH } from "@/auth/password-policy";
import { useSession } from "@/offline/hooks";
import { ghostBtn, inputClass, labelClass, primaryBtn } from "./ui";

interface AdminUser {
  id: string;
  email: string;
  displayName: string | null;
  role: "user" | "admin";
  activeExpenses: number;
  createdAt: string;
}

const ERRORS: Record<string, string> = {
  forbidden: "Solo los administradores pueden hacer esto.",
  unauthorized: "Tu sesión venció: volvé a iniciar sesión.",
  cannot_delete_self: "No podés borrar tu propia cuenta.",
  confirmation_mismatch: "El correo de confirmación no coincide.",
  weak_password: `La contraseña debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres y no ser igual al correo.`,
  not_found: "La cuenta ya no existe.",
  rate_limited: "Demasiados pedidos seguidos: esperá un momento.",
};

async function call<T>(path: string, init: RequestInit = {}): Promise<{ ok: true; value: T } | { ok: false; message: string }> {
  try {
    const r = await fetch(path, { credentials: "same-origin", cache: "no-store", ...init, headers: { "content-type": "application/json", ...init.headers } });
    const body = (await r.json().catch(() => ({}))) as { error?: string } & Record<string, unknown>;
    return r.ok ? { ok: true, value: body as T } : { ok: false, message: ERRORS[body.error ?? ""] ?? "No se pudo completar la operación." };
  } catch {
    return { ok: false, message: "Sin conexión: la administración necesita internet." };
  }
}

/** Administración de cuentas. Solo se monta con rol admin; igualmente el servidor verifica el rol en cada pedido. */
export function AdminPanel() {
  const session = useSession();
  const myEmail = session.status === "user" ? session.email : null;
  const [users, setUsers] = useState<AdminUser[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    const r = await call<{ users: AdminUser[] }>("/api/admin/users");
    if (r.ok) setUsers(r.value.users);
    else setMessage({ kind: "error", text: r.message });
  }, []);
  useEffect(() => {
    let live = true;
    void call<{ users: AdminUser[] }>("/api/admin/users").then((r) => {
      if (!live) return;
      if (r.ok) setUsers(r.value.users);
      else setMessage({ kind: "error", text: r.message });
    });
    return () => {
      live = false;
    };
  }, []);

  function toggle(u: AdminUser) {
    setOpen(open === u.id ? null : u.id);
    setName(u.displayName ?? "");
    setPassword("");
    setConfirm("");
    setDeleting(null);
  }

  async function saveName(u: AdminUser) {
    const r = await call(`/api/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ displayName: name }) });
    setMessage(r.ok ? { kind: "ok", text: "Nombre actualizado." } : { kind: "error", text: r.message });
    if (r.ok) void load();
  }

  async function resetPassword(u: AdminUser) {
    const r = await call<{ sessionsRevoked: number }>(`/api/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify({ password }) });
    if (r.ok) {
      setPassword("");
      setMessage({ kind: "ok", text: `Contraseña cambiada. Se cerraron ${r.value.sessionsRevoked} sesión(es) de esa cuenta.` });
    } else setMessage({ kind: "error", text: r.message });
  }

  async function remove(u: AdminUser) {
    const r = await call<{ expensesDeleted: number }>(`/api/admin/users/${u.id}`, { method: "DELETE", body: JSON.stringify({ confirmEmail: confirm }) });
    if (r.ok) {
      setMessage({ kind: "ok", text: `Cuenta borrada (${r.value.expensesDeleted} gastos eliminados).` });
      setOpen(null);
      setDeleting(null);
      void load();
    } else setMessage({ kind: "error", text: r.message });
  }

  return (
    <section className="space-y-3 rounded-xl border border-gold/40 bg-surface p-4">
      <h2 className="text-lg font-semibold">Administración de cuentas</h2>
      <p className="text-xs text-muted">Solo visible para administradores. Los cambios son inmediatos y borrar una cuenta no se puede deshacer.</p>
      {message && <p role={message.kind === "error" ? "alert" : "status"} className={`rounded-xl px-3 py-2 text-sm ${message.kind === "error" ? "bg-bad-bg text-bad" : "bg-ok-bg text-ok"}`}>{message.text}</p>}
      {users === null ? (
        <p className="text-sm text-muted">Cargando…</p>
      ) : (
        <ul className="space-y-2">
          {users.map((u) => {
            const self = u.email === myEmail;
            return (
              <li key={u.id} className="rounded-xl border border-line p-3 text-sm">
                <button className="flex w-full items-start justify-between gap-2 text-left" onClick={() => toggle(u)} aria-expanded={open === u.id}>
                  <span className="min-w-0">
                    <span className="block break-all font-medium">{u.displayName ?? u.email}{u.role === "admin" && <span className="ml-2 rounded bg-gold/20 px-1.5 text-xs text-gold">admin</span>}{self && <span className="ml-1 text-xs text-muted">(vos)</span>}</span>
                    {u.displayName && <span className="block break-all text-xs text-muted">{u.email}</span>}
                    <span className="block text-xs text-muted">{u.activeExpenses} gastos activos · alta {new Date(u.createdAt).toLocaleDateString("es-AR")}</span>
                  </span>
                  <span aria-hidden="true">{open === u.id ? "▴" : "▾"}</span>
                </button>
                {open === u.id && (
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className={labelClass} htmlFor={`an-${u.id}`}>Nombre visible</label>
                      <div className="flex gap-2">
                        <input id={`an-${u.id}`} className={inputClass} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Vacío = mostrar el correo" />
                        <button className={ghostBtn} onClick={() => void saveName(u)}>Guardar</button>
                      </div>
                    </div>
                    <div>
                      <label className={labelClass} htmlFor={`ap-${u.id}`}>Nueva contraseña</label>
                      <div className="flex gap-2">
                        <input id={`ap-${u.id}`} type="password" autoComplete="new-password" className={inputClass} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />
                        <button className={ghostBtn} disabled={password.length < MIN_PASSWORD_LENGTH} onClick={() => void resetPassword(u)}>Cambiar</button>
                      </div>
                      <p className="mt-1 text-xs text-muted">{self ? "Cambia tu propia contraseña; tu sesión actual sigue abierta." : "Cierra todas las sesiones abiertas de esa cuenta."}</p>
                    </div>
                    {!self && (deleting === u.id ? (
                      <div className="space-y-2 rounded-lg border border-bad/40 bg-bad-bg p-3 text-bad" role="alertdialog" aria-label="Confirmar borrado de la cuenta">
                        <p>Se borran la cuenta, sus {u.activeExpenses} gastos activos, categorías, gastos compartidos y sesiones. Para confirmar escribí <strong className="break-all">{u.email}</strong>.</p>
                        <input className={inputClass} aria-label="Correo de la cuenta a borrar" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoCapitalize="none" />
                        <div className="flex gap-2">
                          <button className={primaryBtn} disabled={confirm.trim().toLowerCase() !== u.email} onClick={() => void remove(u)}>Borrar definitivamente</button>
                          <button className={ghostBtn} onClick={() => { setDeleting(null); setConfirm(""); }}>Cancelar</button>
                        </div>
                      </div>
                    ) : (
                      <button className={`${ghostBtn} text-bad`} onClick={() => setDeleting(u.id)}>Borrar cuenta…</button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
