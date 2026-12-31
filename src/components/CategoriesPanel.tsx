"use client";

import { useState } from "react";
import { CATEGORY_COLORS, categoryColor, withAlpha } from "@/domain";
import { getLocalDb } from "@/offline/db";
import { useCategories } from "@/offline/hooks";
import { setCategoryColor } from "@/offline/repo";

/** Colores de las categorías: se asignan solos (pastel) y acá se pueden cambiar. */
export function CategoriesPanel() {
  const categories = useCategories();
  const [open, setOpen] = useState<string | null>(null);
  if (!categories || categories.length === 0) return null;
  return (
    <section className="space-y-2 rounded-xl border border-line bg-surface p-4">
      <h2 className="text-lg font-semibold">Colores de categorías</h2>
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
            </li>
          );
        })}
      </ul>
    </section>
  );
}
