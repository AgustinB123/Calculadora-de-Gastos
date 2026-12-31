/** Pantalla de carga con el logo animado (CSS puro, sin JS ni red: el ícono está en el precaché del service worker). */
export function Splash({ label = "Cargando…" }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="flex min-h-dvh flex-col items-center justify-center gap-6">
      <div className="relative h-28 w-28">
        <span aria-hidden="true" className="splash-ring absolute inset-0 rounded-[28%] border-2 border-gold/50" />
        {/* eslint-disable-next-line @next/next/no-img-element -- ícono local precacheado; next/image añadiría una petición de optimización */}
        <img src="/icons/icon-192.png" alt="" width={112} height={112} className="splash-logo relative h-28 w-28 rounded-[28%]" />
      </div>
      <p className="font-display text-lg font-semibold text-muted">{label}</p>
    </div>
  );
}
