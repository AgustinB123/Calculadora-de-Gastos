/** Descarga un archivo generado en el dispositivo (funciona offline; sin servidor). */
export function downloadText(filename: string, mime: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export const todayStamp = () => new Date().toISOString().slice(0, 10);
/** BOM para que Excel abra el CSV en UTF-8 (tildes y ñ). */
export const CSV_BOM = "\uFEFF";
