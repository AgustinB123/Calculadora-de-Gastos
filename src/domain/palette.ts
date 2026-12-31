/**
 * Paleta pastel para categorías (y series de gráficos): tonos suaves, de luminosidad parecida, que se distinguen
 * entre sí sobre el fondo oscuro sin ser chillones. Se usan como borde/relleno sutil, nunca como texto.
 */
export const CATEGORY_COLORS = [
  "#e8b4b8", // rosa
  "#a9d1b5", // salvia
  "#a8c4e8", // cielo
  "#e8d29b", // arena
  "#c9b3e8", // lavanda
  "#9fd6d2", // turquesa
  "#eabf9f", // durazno
  "#c3d98f", // pistacho
  "#e3a9cf", // orquídea
  "#9db5cf", // acero
  "#d9c6a5", // trigo
  "#b5e0e8", // hielo
] as const;

export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

const hash = (text: string): number => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
};

/** Color automático para una categoría nueva: el menos usado hasta ahora (así dos categorías no repiten color mientras haya paleta). */
export function pickCategoryColor(used: readonly (string | null | undefined)[]): string {
  const counts = new Map<string, number>(CATEGORY_COLORS.map((c) => [c, 0]));
  for (const u of used) {
    const key = u?.toLowerCase();
    if (key && counts.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best: string = CATEGORY_COLORS[0];
  for (const color of CATEGORY_COLORS) if ((counts.get(color) ?? 0) < (counts.get(best) ?? 0)) best = color;
  return best;
}

/** Color de una categoría; las anteriores a esta función (sin color guardado) reciben uno estable derivado de su id. */
export function categoryColor(category: { id: string; color?: string | null }): string {
  return category.color && COLOR_RE.test(category.color) ? category.color : CATEGORY_COLORS[hash(category.id) % CATEGORY_COLORS.length]!;
}

/** Color estable para cualquier clave (p. ej. el código de una moneda). */
export function colorForKey(key: string): string {
  return CATEGORY_COLORS[hash(key) % CATEGORY_COLORS.length]!;
}

/** `#rrggbb` + opacidad 0-1 -> `#rrggbbaa` (para rellenos sutiles). */
export function withAlpha(hex: string, alpha: number): string {
  const a = Math.round(Math.min(1, Math.max(0, alpha)) * 255).toString(16).padStart(2, "0");
  return `${hex}${a}`;
}
