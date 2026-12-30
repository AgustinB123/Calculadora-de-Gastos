"use client";

import { useState, useSyncExternalStore } from "react";
import { getInstallSnapshot, promptInstall, SERVER_INSTALL_STATE, subscribeInstall } from "@/pwa/install";
import { primaryBtn } from "./ui";

export function InstallPanel() {
  const state = useSyncExternalStore(subscribeInstall, getInstallSnapshot, () => SERVER_INSTALL_STATE);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);

  const installed = state.standalone || state.installedNow;

  async function install() {
    setBusy(true);
    try {
      const outcome = await promptInstall();
      if (outcome === "dismissed") setDismissed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Instalar app</h2>
        <span
          className={`rounded-full px-2 py-0.5 text-xs font-medium ${installed ? "bg-ok-bg text-ok" : "bg-gold/10 text-muted"}`}
          role="status"
        >
          {installed ? "Instalada" : state.canPrompt ? "Disponible" : "No instalada"}
        </span>
      </div>

      {installed ? (
        <p className="text-sm text-muted">
          {state.standalone ? "Estás usando la app instalada." : "Listo: buscá “Gastos” en la pantalla de inicio de tu celular."} Funciona sin conexión y tus datos quedan en este dispositivo.
        </p>
      ) : state.platform === "ios" ? (
        <>
          <p className="text-sm text-muted">En iPhone y iPad se instala desde Safari (no desde Chrome ni desde otras apps):</p>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Abrí esta página en <strong>Safari</strong>.</li>
            <li>Tocá el botón <strong>Compartir</strong> (el cuadrado con la flecha hacia arriba).</li>
            <li>Elegí <strong>Agregar a inicio</strong> (<em>Add to Home Screen</em>).</li>
            <li>Confirmá con <strong>Agregar</strong>.</li>
          </ol>
        </>
      ) : state.canPrompt ? (
        <>
          <p className="text-sm text-muted">Instalala para abrirla desde el ícono del celular, a pantalla completa y sin conexión.</p>
          <button className={`${primaryBtn} w-full`} disabled={busy} onClick={() => void install()}>
            {busy ? "Abriendo…" : "Instalar app"}
          </button>
          {dismissed && <p className="text-xs text-muted">No pasa nada: podés instalarla cuando quieras desde acá.</p>}
        </>
      ) : (
        <p className="text-sm text-muted">
          Si usás Chrome o Edge en Android, abrí el menú (⋮) y elegí <strong>Instalar app</strong> o <strong>Agregar a pantalla principal</strong>. El botón directo aparece cuando el navegador lo permite (requiere HTTPS y haber usado la app unos segundos).
        </p>
      )}
    </section>
  );
}
