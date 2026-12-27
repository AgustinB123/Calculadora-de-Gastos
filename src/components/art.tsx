/** Ilustraciones mínimas (SVG inline, sin red): decorativas, por eso `aria-hidden`. */

export function Sprout({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" fill="none">
      <g className="sway">
        <path d="M16 28V15" stroke="#d9a93b" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M16 16c0-5.5 3.8-8.6 9.5-8.8.2 5.6-3.6 8.9-9.5 8.8Z" fill="#f4c84f" />
        <path d="M16 19.5c0-4.2-3-6.6-7.6-6.8-.1 4.4 2.9 7 7.6 6.8Z" fill="#d9a93b" />
      </g>
    </svg>
  );
}

export function Cloud({ className = "h-16 w-40" }: { className?: string }) {
  return (
    <svg viewBox="0 0 160 64" className={className} aria-hidden="true" fill="currentColor">
      <path d="M32 56a22 22 0 0 1-2-43.9A30 30 0 0 1 88 14a24 24 0 0 1 44 14 18 18 0 0 1-2 28Z" />
    </svg>
  );
}

export function Sparkle({ className = "h-3 w-3", delay = "0s" }: { className?: string; delay?: string }) {
  return (
    <svg viewBox="0 0 20 20" className={`twinkle ${className}`} style={{ "--d": delay } as React.CSSProperties} aria-hidden="true">
      <path d="M10 0c.8 5.6 4.4 9.2 10 10-5.6.8-9.2 4.4-10 10-.8-5.6-4.4-9.2-10-10C5.6 9.2 9.2 5.6 10 0Z" fill="currentColor" />
    </svg>
  );
}

/** Check que se "dibuja" al aparecer (feedback de guardado). */
export function CheckDraw({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="none">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.6" opacity="0.35" />
      <path className="draw" d="M7 12.5l3.2 3.2L17 8.8" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Rueda que gira mientras se sincroniza. */
export function SyncSpinner({ className = "h-3.5 w-3.5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`spin ${className}`} aria-hidden="true" fill="none">
      <path d="M21 12a9 9 0 1 1-3-6.7" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M21 4v5h-5" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Nubes lentas y grano de papel detrás de todo (muy sutil para no competir con los números). */
export function Scene() {
  return (
    <div className="scene" aria-hidden="true">
      <span className="cloud top-[12%]" style={{ animationDuration: "85s" }}>
        <Cloud className="h-16 w-44" />
      </span>
      <span className="cloud top-[46%]" style={{ animationDuration: "110s", animationDelay: "-40s" }}>
        <Cloud className="h-12 w-32" />
      </span>
      <span className="cloud top-[74%]" style={{ animationDuration: "140s", animationDelay: "-90s" }}>
        <Cloud className="h-20 w-52" />
      </span>
    </div>
  );
}
