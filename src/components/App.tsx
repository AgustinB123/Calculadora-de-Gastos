"use client";

import { useEffect, useState } from "react";
import { startSyncWorker } from "@/offline/sync-worker";
import { startInstallListener } from "@/pwa/install";
import { CheckDraw, Scene } from "./art";
import { AccountPanel } from "./AccountPanel";
import { QuotaNotice } from "./QuotaBadge";
import { BackupPanel } from "./BackupPanel";
import { BudgetAlerts } from "./BudgetAlerts";
import { BudgetsPanel } from "./BudgetsPanel";
import { Converter } from "./Converter";
import { Dashboard } from "./Dashboard";
import { ExpenseForm } from "./ExpenseForm";
import { History } from "./History";
import { InstallPanel } from "./InstallPanel";
import { StatusBar } from "./StatusBar";
import { SyncPanel } from "./SyncPanel";

const TABS = [
  { id: "add", label: "Cargar" },
  { id: "history", label: "Historial" },
  { id: "summary", label: "Resumen" },
  { id: "convert", label: "Convertir" },
  { id: "more", label: "Más" },
] as const;
type Tab = (typeof TABS)[number]["id"];

export function App() {
  const [tab, setTab] = useState<Tab>("add");
  const [saved, setSaved] = useState(false);

  useEffect(() => startSyncWorker(), []);
  useEffect(() => startInstallListener(), []);

  return (
    <div className="relative mx-auto min-h-dvh max-w-md pb-24">
      <Scene />
      <div className="relative z-[1]">
      <StatusBar />
      <BudgetAlerts />
      <main key={tab} className="view p-4">
        {tab === "add" && (
          <>
            {saved && (
              <p role="status" className="pop mb-3 flex items-center gap-2 rounded-xl bg-ok-bg px-3 py-2 text-sm font-medium text-ok">
                <CheckDraw /> Gasto guardado en este dispositivo
              </p>
            )}
            <QuotaNotice />
            <ExpenseForm
              onDone={() => {
                setSaved(true);
                setTimeout(() => setSaved(false), 2500);
              }}
            />
          </>
        )}
        {tab === "history" && <History />}
        {tab === "summary" && <Dashboard />}
        {tab === "convert" && <Converter />}
        {tab === "more" && (
          <div className="space-y-5">
            <AccountPanel />
            <BudgetsPanel />
            <BackupPanel />
            <SyncPanel />
            <InstallPanel />
          </div>
        )}
      </main>
      </div>
      <nav className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        <div className="relative mx-auto grid max-w-md grid-cols-5">
          <span
            aria-hidden="true"
            className="nav-indicator absolute top-0 h-0.5 w-1/5 px-3"
            style={{ transform: `translateX(${TABS.findIndex((t) => t.id === tab) * 100}%)` }}
          >
            <span className="block h-full rounded-full bg-gold shadow-[0_0_10px_rgb(244_200_79/0.7)]" />
          </span>
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
              className={`py-3.5 text-sm font-semibold transition-colors ${tab === t.id ? "text-gold" : "text-muted"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
