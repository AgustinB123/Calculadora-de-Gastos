"use client";

import type { RatePoint } from "@/domain";

/** Gráficos en SVG puro: sin librerías (carga instantánea, funcionan sin conexión y rinden bien en móvil). */

export interface Slice {
  key: string;
  label: string;
  value: number;
  color: string;
}

const R = 40;
const C = 2 * Math.PI * R;

/** Torta tipo "donut". El detalle (nombres, montos) va en una lista aparte para que sea legible y accesible. */
export function Donut({ slices, center, caption }: { slices: readonly Slice[]; center: string; caption: string }) {
  const total = slices.reduce((a, s) => a + s.value, 0);
  let offset = 0;
  return (
    <svg viewBox="0 0 100 100" className="mx-auto h-44 w-44" role="img" aria-label={`${caption}: ${slices.map((s) => `${s.label} ${total > 0 ? Math.round((s.value / total) * 100) : 0}%`).join(", ")}`}>
      <circle cx="50" cy="50" r={R} fill="none" stroke="currentColor" className="text-line/50" strokeWidth="13" />
      {total > 0 &&
        slices.map((s) => {
          const len = (s.value / total) * C;
          const el = (
            <circle
              key={s.key}
              cx="50"
              cy="50"
              r={R}
              fill="none"
              stroke={s.color}
              strokeWidth="13"
              strokeDasharray={`${Math.max(len - (slices.length > 1 ? 0.8 : 0), 0)} ${C - len + (slices.length > 1 ? 0.8 : 0)}`}
              strokeDashoffset={-offset}
              transform="rotate(-90 50 50)"
            />
          );
          offset += len;
          return el;
        })}
      <text x="50" y="48" textAnchor="middle" className="fill-current text-[7px] font-semibold">{center}</text>
      <text x="50" y="58" textAnchor="middle" className="fill-muted text-[4.5px]">{caption}</text>
    </svg>
  );
}

export interface LineSeries {
  key: string;
  label: string;
  color: string;
  points: readonly RatePoint[];
}

const W = 320;
const H = 170;
const PAD = { l: 8, r: 8, t: 10, b: 22 };

const fmtDate = (t: number) => new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "short" }).format(new Date(t));

/** Puntos unidos por una línea fina: cada punto es una cotización real usada o guardada (no se interpola nada). */
export function PointsChart({ series, yLabel, format }: { series: readonly LineSeries[]; yLabel: string; format: (n: number) => string }) {
  const all = series.flatMap((s) => s.points);
  if (all.length === 0) return <p className="py-6 text-center text-sm text-muted">Sin datos en este período.</p>;
  const t0 = Math.min(...all.map((p) => p.t));
  const t1 = Math.max(...all.map((p) => p.t));
  const lo = Math.min(...all.map((p) => p.rate));
  const hi = Math.max(...all.map((p) => p.rate));
  const spanY = hi - lo || Math.abs(hi) * 0.1 || 1;
  const yMin = lo - spanY * 0.1;
  const yMax = hi + spanY * 0.1;
  const x = (t: number) => PAD.l + (t1 === t0 ? (W - PAD.l - PAD.r) / 2 : ((t - t0) / (t1 - t0)) * (W - PAD.l - PAD.r));
  const y = (v: number) => PAD.t + (1 - (v - yMin) / (yMax - yMin)) * (H - PAD.t - PAD.b);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Evolución de ${yLabel}`}>
      {[yMax, (yMax + yMin) / 2, yMin].map((v) => (
        <g key={v}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke="currentColor" className="text-line/60" strokeDasharray="2 3" strokeWidth="0.6" />
          <text x={PAD.l + 1} y={y(v) - 2} className="fill-muted text-[7px]">{format(v)}</text>
        </g>
      ))}
      <text x={PAD.l} y={H - 6} className="fill-muted text-[7px]">{fmtDate(t0)}</text>
      <text x={W - PAD.r} y={H - 6} textAnchor="end" className="fill-muted text-[7px]">{fmtDate(t1)}</text>
      {series.map((s) => (
        <g key={s.key}>
          {s.points.length > 1 && <polyline points={s.points.map((p) => `${x(p.t)},${y(p.rate)}`).join(" ")} fill="none" stroke={s.color} strokeOpacity="0.55" strokeWidth="1.2" />}
          {s.points.map((p) => (
            <circle key={`${p.t}-${p.rate}`} cx={x(p.t)} cy={y(p.rate)} r="2.6" fill={s.color} stroke="#15130e" strokeWidth="0.8">
              <title>{`${s.label}: ${format(p.rate)} · ${fmtDate(p.t)}`}</title>
            </circle>
          ))}
        </g>
      ))}
    </svg>
  );
}
