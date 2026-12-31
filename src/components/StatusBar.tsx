"use client";

import { useEffect, useState } from "react";
import { useQueueCounts, useSession, useSyncState } from "@/offline/hooks";
import { Sprout, SyncSpinner } from "./art";
import { QuotaBadge } from "./QuotaBadge";

export function StatusBar() {
  const [online, setOnline] = useState(true);
  const counts = useQueueCounts();
  const { running, pulling } = useSyncState();
  const session = useSession();
  const email = session.status === "user" || session.status === "offline" || session.status === "restoring" ? session.email : null;

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  const pending = counts?.pending ?? 0;
  const errors = counts?.error ?? 0;

  return (
    <header className="sticky top-0 z-10 border-b border-line bg-bg/90 px-4 py-2 text-sm backdrop-blur">
      <div className="flex items-center justify-between gap-2">
      <span className="flex items-center gap-1.5 font-display text-base font-semibold">
        <Sprout />
        Gastos
      </span>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${online ? "bg-ok-bg text-ok" : "bg-warn-bg text-yellow"}`}>
          {online ? "● Online" : "● Offline"}
        </span>
        {/* `key` re-monta la insignia al cambiar el conteo: se anima cada vez que la cola cambia */}
        <span
          key={running || pulling ? "running" : pending}
          className={`pop flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold ${pending > 0 || running || pulling ? "bg-gold/15 text-gold" : "bg-surface-2 text-muted"}`}
          title="Cambios guardados en este dispositivo que todavía no se sincronizaron"
        >
          {running || pulling ? (
            <>
              <SyncSpinner /> {pulling && !running ? "Descargando…" : "Sincronizando…"}
            </>
          ) : (
            `${pending} pendiente${pending === 1 ? "" : "s"}`
          )}
        </span>
        {errors > 0 && <span className="rounded-full bg-bad-bg px-2.5 py-1 text-xs font-semibold text-bad">{errors} con error</span>}
      </div>
      </div>
      {email && (
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-sm" title={email}>
            Hola, <strong className="font-semibold">{email}</strong>
          </p>
          <QuotaBadge />
        </div>
      )}
    </header>
  );
}
