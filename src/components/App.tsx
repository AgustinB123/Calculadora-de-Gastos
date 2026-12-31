"use client";

import { useEffect, useState } from "react";
import { useCustomCurrencies, useSession } from "@/offline/hooks";
import { startSyncWorker } from "@/offline/sync-worker";
import { startInstallListener } from "@/pwa/install";
import { CheckDraw, Scene } from "./art";
import { AccountPanel } from "./AccountPanel";
import { AdminPanel } from "./AdminPanel";
import { ProfilePanel } from "./ProfilePanel";
import { QuotaNotice } from "./QuotaBadge";
import { BackupPanel } from "./BackupPanel";
import { BudgetAlerts } from "./BudgetAlerts";
import { BudgetsPanel } from "./BudgetsPanel";
import { CategoriesPanel } from "./CategoriesPanel";
import { CurrenciesTab } from "./CurrenciesTab";
import { FriendsPanel } from "./FriendsPanel";
import { Dashboard } from "./Dashboard";
import { ExpenseForm } from "./ExpenseForm";
import { History } from "./History";
import { InstallPanel } from "./InstallPanel";
import { ShareAppPanel } from "./ShareAppPanel";
import { Splash } from "./Splash";
import { StatusBar } from "./StatusBar";
import { SyncPanel } from "./SyncPanel";

const TABS = [
  { id: "add", label: "Cargar" },
  { id: "history", label: "Historial" },
  { id: "summary", label: "Resumen" },
  { id: "fx", label: "Monedas" },
  { id: "friends", label: "Amigos" },
  { id: "more", label: "Más" },
] as const;
type Tab = (typeof TABS)[number]["id"];

function AuthGate({ checking, offline }: { checking: boolean; offline: boolean }) {
  if (checking) return <Splash />;
  return (
    <div className="relative mx-auto min-h-dvh max-w-md p-4">
      <Scene />
      <div className="relative z-[1] space-y-4 pt-10">
        <h1 className="font-display text-2xl font-semibold">Calculadora de Gastos</h1>
        <p className="text-sm text-muted">Iniciá sesión o creá tu cuenta para ver y cargar tus gastos. Tus datos quedan aislados de los de otras personas.</p>
        {offline && <p role="status" className="rounded-xl bg-warn-bg px-3 py-2 text-sm text-yellow">Sin conexión: para iniciar sesión necesitás internet.</p>}
        <AccountPanel />
      </div>
    </div>
  );
}

export function App() {
  const [tab, setTab] = useState<Tab>("add");
  const [saved, setSaved] = useState(false);

  const session = useSession();
  useCustomCurrencies(); // carga las monedas personalizadas en el registro del dominio antes de mostrar montos

  useEffect(() => startSyncWorker(), []);
  useEffect(() => startInstallListener(), []);

  // Sin sesión no se muestra ninguna cuenta ni consumo: los datos locales quedan guardados pero ocultos hasta entrar.
  // `restoring` = sesión recordada en este dispositivo: se entra directo y se valida en segundo plano.
  const hasAccount = session.status === "user" || session.status === "restoring" || (session.status === "offline" && session.email !== null);
  if (!hasAccount) return <AuthGate checking={session.status === "unknown"} offline={session.status === "offline"} />;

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
        {tab === "fx" && <CurrenciesTab />}
        {tab === "friends" && <FriendsPanel />}
        {tab === "more" && (
          <div className="space-y-5">
            <AccountPanel />
            {(session.status === "user" || session.status === "restoring") && <ProfilePanel />}
            {session.status === "user" && session.role === "admin" && <AdminPanel />}
            <CategoriesPanel />
            <BudgetsPanel />
            <BackupPanel />
            <SyncPanel />
            <InstallPanel />
            <ShareAppPanel />
          </div>
        )}
      </main>
      </div>
      <nav className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
        <div className="relative mx-auto grid max-w-md grid-cols-6">
          <span
            aria-hidden="true"
            className="nav-indicator absolute top-0 h-0.5 w-1/6 px-3"
            style={{ transform: `translateX(${TABS.findIndex((t) => t.id === tab) * 100}%)` }}
          >
            <span className="block h-full rounded-full bg-gold shadow-[0_0_10px_rgb(244_200_79/0.7)]" />
          </span>
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
              className={`py-3.5 text-[13px] font-semibold transition-colors ${tab === t.id ? "text-gold" : "text-muted"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}
