"use client";

import { useState } from "react";
import { canonicalUrl, copyText, shareMessage, shareOrCopy } from "@/pwa/share";
import { ghostBtn, primaryBtn } from "./ui";

/** "Compartir app": menú nativo del celular o copiar el enlace; más un mensaje listo para WhatsApp. */
export function ShareAppPanel() {
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const url = () => canonicalUrl(window.location);

  async function share() {
    const outcome = await shareOrCopy(url(), {
      share: typeof navigator.share === "function" ? (data) => navigator.share(data) : undefined,
      copy: copyText,
    });
    setFeedback(
      outcome === "shared"
        ? { kind: "ok", text: "Listo, compartiste la app." }
        : outcome === "failed"
          ? { kind: "error", text: "No se pudo copiar el enlace. Seleccionalo y copialo a mano." }
          : { kind: "ok", text: "Enlace copiado" },
    );
  }

  async function copy(text: string, ok: string) {
    setFeedback((await copyText(text)) ? { kind: "ok", text: ok } : { kind: "error", text: "No se pudo copiar. Seleccionalo y copialo a mano." });
  }

  return (
    <section className="space-y-3 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-lg font-semibold">Compartir app</h2>
      <p className="text-xs text-muted">Mandale el enlace a quien quieras. Solo se comparte la dirección de la app: nada de tu cuenta ni de tus gastos.</p>
      <div className="grid grid-cols-2 gap-2">
        <button className={primaryBtn} onClick={() => void share()}>Compartir app</button>
        <button className={ghostBtn} onClick={() => void copy(url(), "Enlace copiado")}>Copiar enlace</button>
      </div>
      <button className={`${ghostBtn} w-full`} onClick={() => void copy(shareMessage(url()), "Mensaje copiado: pegalo en WhatsApp o donde quieras")}>
        Copiar mensaje para WhatsApp
      </button>
      {feedback && (
        <p role={feedback.kind === "error" ? "alert" : "status"} className={`rounded-xl px-3 py-2 text-sm ${feedback.kind === "error" ? "bg-bad-bg text-bad" : "bg-ok-bg text-ok"}`}>
          {feedback.text}
        </p>
      )}
    </section>
  );
}
