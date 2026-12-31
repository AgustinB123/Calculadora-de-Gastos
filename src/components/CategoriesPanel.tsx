"use client";

import { useState } from "react";
import { CATEGORY_COLORS, categoryColor, withAlpha } from "@/domain";
import { getLocalDb } from "@/offline/db";
import { useCategories } from "@/offline/hooks";
import { deleteCategory, FALLBACK_CATEGORY, setCategoryColor, ValidationError } from "@/offline/repo";

/** Colores de las categorías: se asignan solos (pastel) y acá se pueden cambiar. */
export function CategoriesPanel() {
  const categories = useCategories();
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function remove(id: string) {
    setConfirm(null);
    try {
      const { reassigned } = await deleteCategory(getLocalDb(), id);
      setMessage({ kind: "ok", text: reassigned > 0 ? `Categoría borrada. ${reassigned} gasto${reassigned === 1 ? "" : "s"} pasaron a “${FALLBACK_CATEGORY}”: no se perdió ninguno.` : "Categoría borrada." });
    } catch (e) {
      setMessage({ kind: "error", text: e instanceof ValidationError ? e.message : "No se pudo borrar la categoría." });
    }
  }
  if (!categories || categories.length === 0) return null;
  return (
    <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-lg font-semibold">Categorías</h2>
      <p className="text-xs text-muted">Tocá una para cambiar su color o borrarla. Al borrar, sus gastos pasan a “{FALLBACK_CATEGORY}”: nunca se pierden consumos.</p>
      {message && <p role={message.kind === "error" ? "alert" : "status"} className={`rounded-xl px-3 py-2 text-sm ${message.kind === "error" ? "bg-bad-bg text-bad" : "bg-ok-bg text-ok"}`}>{message.text}</p>}
      <ul className="space-y-2">
        {categories.map((c) => {
          const color = categoryColor(c);
          return (
            <li key={c.id} className="rounded-lg border border-l-4 p-2" style={{ borderColor: withAlpha(color, 0.35), borderLeftColor: color, background: withAlpha(color, 0.08) }}>
              <button className="flex w-full items-center justify-between gap-2 text-left" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                <span className="truncate font-medium">{c.name}</span>
                <span aria-hidden="true" className="h-5 w-5 rounded-full" style={{ background: color }} />
              </button>
              {open === c.id && (
                <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={`Color de ${c.name}`}>
                  {CATEGORY_COLORS.map((option) => (
                    <button
                      key={option}
                      aria-label={`Color ${option}`}
                      aria-pressed={option === color}
                      className={`h-8 w-8 rounded-full border-2 ${option === color ? "border-ink" : "border-transparent"}`}
                      style={{ background: option }}
                      onClick={() => void setCategoryColor(getLocalDb(), c.id, option).then(() => setOpen(null))}
                    />
                  ))}
                </div>
              )}
              {open === c.id && (
                <div className="mt-3">
                  {confirm === c.id ? (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span>¿Borrar “{c.name}”? Sus gastos pasan a “{FALLBACK_CATEGORY}”.</span>
                      <button className="rounded-xl border border-bad/50 px-3 py-1.5 text-bad" onClick={() => void remove(c.id)}>Sí, borrar</button>
                      <button className="rounded-xl border border-line px-3 py-1.5" onClick={() => setConfirm(null)}>Cancelar</button>
                    </div>
                  ) : (
                    <button className="rounded-xl border border-line px-3 py-1.5 text-sm text-bad" onClick={() => setConfirm(c.id)}>Borrar categoría</button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
