"use client";

import { useState } from "react";
import { Converter } from "./Converter";
import { CurrenciesPanel } from "./CurrenciesPanel";
import { FxAnalysis } from "./FxAnalysis";
import { ghostBtn } from "./ui";

const VIEWS = [
  { id: "convert", label: "Convertir" },
  { id: "analysis", label: "Análisis" },
  { id: "mine", label: "Mis monedas" },
] as const;

/** Todo lo de monedas en una sola pestaña: conversor, análisis de cotizaciones y monedas personalizadas. */
export function CurrenciesTab() {
  const [view, setView] = useState<(typeof VIEWS)[number]["id"]>("convert");
  return (
    <div className="space-y-4">
      <div className="flex gap-1" role="tablist" aria-label="Monedas">
        {VIEWS.map((v) => (
          <button key={v.id} role="tab" aria-selected={view === v.id} className={`${ghostBtn} flex-1 ${view === v.id ? "!border-gold !text-gold" : ""}`} onClick={() => setView(v.id)}>{v.label}</button>
        ))}
      </div>
      {view === "convert" && <Converter />}
      {view === "analysis" && <FxAnalysis />}
      {view === "mine" && <CurrenciesPanel />}
    </div>
  );
}
