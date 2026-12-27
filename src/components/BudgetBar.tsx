import { BASE_CURRENCY, formatMoney, type BudgetProgress } from "@/domain";

const COLORS = { ok: "bg-ok-bg0", warning: "bg-yellow", exceeded: "bg-bad" } as const;
const TEXT = { ok: "text-muted", warning: "text-yellow", exceeded: "text-bad" } as const;

export function BudgetBar({ label, progress }: { label: string; progress: BudgetProgress }) {
  const pct = Math.round(progress.ratio * 100);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <span className="truncate font-medium">{label}</span>
        <span className={`shrink-0 font-semibold ${TEXT[progress.level]}`}>{pct}%</span>
      </div>
      <div
        className="mt-1 h-2.5 overflow-hidden rounded-full bg-line"
        role="progressbar"
        aria-label={`Presupuesto ${label}`}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className={`bar-fill h-full ${COLORS[progress.level]}`} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
      <div className={`mt-1 text-xs ${TEXT[progress.level]}`}>
        {formatMoney(progress.spent, BASE_CURRENCY)} de {formatMoney(progress.monthlyLimit, BASE_CURRENCY)}
        {progress.level === "exceeded"
          ? ` · excedido por ${formatMoney(Math.abs(progress.remaining), BASE_CURRENCY)}`
          : ` · quedan ${formatMoney(progress.remaining, BASE_CURRENCY)}`}
      </div>
    </div>
  );
}
