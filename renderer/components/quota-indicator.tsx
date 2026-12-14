"use client";

import { useEffect, useRef, useState } from "react";
import { Gauge, RefreshCw } from "lucide-react";
import { maxActiveQuotaPercent, type QuotaWindowState, type UserQuotaSnapshot } from "../../src/shared/quotas";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export function formatQuotaUnits(n: number | null, locale: string): string {
  if (n === null) return "—";
  return new Intl.NumberFormat(locale).format(n);
}

export function formatQuotaReset(iso: string | null, locale: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

type Tone = "ok" | "warn" | "bad";

function windowTone(state: QuotaWindowState): Tone {
  if (state.exhausted || (state.percent !== null && state.percent >= 100)) return "bad";
  if (state.percent !== null && state.percent >= 80) return "warn";
  return "ok";
}

function QuotaRow({ label, state, testId }: { label: string; state: QuotaWindowState; testId?: string }) {
  const { t, locale } = useI18n();
  const limit = state.effectiveLimit;
  if (limit === null) return null;
  const pct = Math.min(100, Math.max(0, Math.round(state.percent ?? 0)));
  const tone = windowTone(state);
  const resetStr = formatQuotaReset(state.resetsAt, locale);
  const maxVal = limit > 0 ? limit : 1;
  const curVal = limit > 0 ? Math.min(state.used, limit) : 1;

  return (
    <div className="space-y-1.5" data-testid={testId} data-tone={tone}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate font-medium text-foreground">{label}</span>
        <span
          className={cn(
            "shrink-0 font-mono tabular-nums",
            tone === "bad" ? "font-semibold text-danger" : tone === "warn" ? "font-semibold text-warning" : "text-muted-foreground",
          )}
        >
          {pct}%
        </span>
      </div>
      <progress
        className="quota-progress"
        data-tone={tone}
        value={curVal}
        max={maxVal}
        aria-label={label}
      />
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
        <span className="font-mono tabular-nums">
          {formatQuotaUnits(state.used, locale)} / {formatQuotaUnits(limit, locale)}
        </span>
        <span>
          {resetStr
            ? t("Сброс: {time}", { time: resetStr })
            : state.window === "session"
              ? t("Отсчёт с первого запроса")
              : null}
        </span>
      </div>
    </div>
  );
}

/**
 * Compact renewable token quota indicator in the sidebar with an inline popover showing
 * session N-hour window, weekly calendar limit, and applicable department/tenant budgets.
 * Uses native `<progress>` with zero inline `style=` attributes to stay strictly CSP-compliant.
 */
export function QuotaIndicator({
  snapshot,
  compact,
  loading = false,
  onRefresh,
}: {
  snapshot: UserQuotaSnapshot | null;
  compact: boolean;
  loading?: boolean;
  onRefresh: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  if (!snapshot) return null;
  const maxPct = maxActiveQuotaPercent(snapshot);
  if (maxPct === null && !snapshot.blocked) return null;

  const displayPct = Math.min(100, Math.max(0, Math.round(maxPct ?? (snapshot.blocked ? 100 : 0))));
  const tone: Tone = snapshot.blocked || displayPct >= 100 ? "bad" : displayPct >= 80 ? "warn" : "ok";
  const label = t("Квота токенов: {percent}%", { percent: displayPct });

  const hasDeptLimit =
    snapshot.department !== null &&
    (snapshot.department.session.effectiveLimit !== null || snapshot.department.weekly.effectiveLimit !== null);
  const hasTenantLimit =
    snapshot.tenant !== null &&
    (snapshot.tenant.session.effectiveLimit !== null || snapshot.tenant.weekly.effectiveLimit !== null);

  return (
    <div ref={rootRef} className={cn("relative", compact ? "flex justify-center" : "w-full")}>
      <button
        type="button"
        data-testid="quota-indicator"
        data-tone={tone}
        data-percent={displayPct}
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) onRefresh();
        }}
        className={cn(
          "flex items-center gap-2.5 rounded-lg border text-sm transition-colors",
          compact ? "size-10 justify-center p-0" : "w-full px-3 py-2 text-start",
          tone === "bad"
            ? "border-red-500/35 bg-red-500/10 text-danger hover:bg-red-500/15"
            : tone === "warn"
              ? "border-amber-500/35 bg-amber-500/10 text-warning hover:bg-amber-500/15"
              : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground light:font-medium light:text-foreground light:hover:bg-[var(--sidebar-hover)]",
        )}
      >
        <Gauge className={cn("shrink-0", compact ? "size-5" : "size-4")} />
        {!compact ? (
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate font-medium">{t("Квота")}</span>
              <span className="shrink-0 font-mono tabular-nums">{displayPct}%</span>
            </div>
            <progress
              className="quota-progress"
              data-tone={tone}
              value={displayPct}
              max={100}
              aria-hidden="true"
            />
          </div>
        ) : null}
      </button>

      {open ? (
        <div
          role="region"
          aria-label={t("Квота токенов")}
          data-testid="quota-popover"
          className={cn(
            "fixed bottom-16 z-40 w-72 space-y-3 rounded-2xl border border-border bg-popover p-4 text-popover-foreground shadow-xl",
            compact ? "start-[4.5rem]" : "start-[16.5rem]",
          )}
        >
          <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
            <p className="text-xs font-semibold text-foreground">{t("Квота токенов")}</p>
            <button
              type="button"
              data-testid="quota-refresh"
              disabled={loading}
              onClick={onRefresh}
              aria-label={t("Обновить")}
              title={t("Обновить")}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              <RefreshCw className={cn("h-3 w-3", loading && "animate-spin")} />
              <span>{t("Обновить")}</span>
            </button>
          </div>

          <div className="space-y-3">
            <QuotaRow
              label={t("Сессионное окно ({h} ч)", { h: snapshot.sessionWindowHours })}
              state={snapshot.session}
              testId="quota-row-session"
            />
            <QuotaRow label={t("Недельный лимит")} state={snapshot.weekly} testId="quota-row-weekly" />
            {hasDeptLimit && snapshot.department ? (
              <div className="space-y-2 border-t border-border pt-2.5" data-testid="quota-row-department">
                <p className="text-[11px] font-medium text-muted-foreground">
                  {t("Бюджет отдела «{name}»", { name: snapshot.department.departmentName })}
                </p>
                <QuotaRow label={t("Сессионное окно")} state={snapshot.department.session} />
                <QuotaRow label={t("Недельный лимит")} state={snapshot.department.weekly} />
              </div>
            ) : null}
            {hasTenantLimit && snapshot.tenant ? (
              <div className="space-y-2 border-t border-border pt-2.5" data-testid="quota-row-tenant">
                <p className="text-[11px] font-medium text-muted-foreground">{t("Лимит организации")}</p>
                <QuotaRow label={t("Сессионное окно")} state={snapshot.tenant.session} />
                <QuotaRow label={t("Недельный лимит")} state={snapshot.tenant.weekly} />
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
