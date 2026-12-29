"use client";

import { useEffect, useState } from "react";
import { OctagonAlert, RefreshCw } from "lucide-react";
import type { QuotaExceededDetail } from "../../src/shared/quotas";
import { useI18n, type T } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { formatQuotaReset, formatQuotaUnits } from "./quota-indicator";

export function quotaScopeTitle(quota: QuotaExceededDetail, t: T): string {
  if (quota.scope === "department") {
    const dept = quota.departmentName?.trim();
    return dept
      ? t("Исчерпан бюджет отдела «{name}»", { name: dept })
      : t("Исчерпан бюджет отдела");
  }
  if (quota.scope === "tenant") return t("Исчерпан общий лимит организации");
  return t("Исчерпана ваша квота токенов");
}

export function quotaWindowLabel(window: QuotaExceededDetail["window"], t: T): string {
  return window === "session" ? t("Сессионное окно") : t("Недельный лимит");
}

export function formatCountdown(resetsAt: string, nowMs: number, t: T): string | null {
  const target = Date.parse(resetsAt);
  if (Number.isNaN(target)) return null;
  const diffSec = Math.max(0, Math.ceil((target - nowMs) / 1000));
  if (diffSec === 0) return t("менее минуты");
  const days = Math.floor(diffSec / 86_400);
  const hours = Math.floor((diffSec % 86_400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return t("{d} д {h} ч", { d: days, h: hours });
  if (hours > 0) return t("{h} ч {m} мин", { h: hours, m: mins });
  if (mins > 0) return t("{m} мин", { m: mins });
  return t("менее минуты");
}

/** Inline feed card rendered when `quota.exceeded` arrives in a personal chat or Space thread. */
export function QuotaExceededCard({
  quota,
  onCheckStatus,
  checking = false,
  className,
}: {
  quota: QuotaExceededDetail;
  onCheckStatus?: () => void;
  checking?: boolean;
  className?: string;
}) {
  const { t, locale } = useI18n();
  const title = quotaScopeTitle(quota, t);
  const winLabel = quotaWindowLabel(quota.window, t);
  const resetStr = formatQuotaReset(quota.resetsAt, locale) ?? quota.resetsAt;

  return (
    <div
      role="alert"
      data-testid="quota-exceeded-card"
      data-scope={quota.scope}
      data-window={quota.window}
      className={cn(
        "anim-rise flex flex-col gap-2 rounded-2xl border border-red-500/35 bg-red-500/10 px-4 py-3 text-sm text-foreground",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <OctagonAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-semibold text-danger">{title}</p>
          <p className="text-xs text-foreground/85">
            {winLabel} ·{" "}
            <span className="font-mono tabular-nums">
              {formatQuotaUnits(quota.used, locale)} / {formatQuotaUnits(quota.limit, locale)}
            </span>{" "}
            · {t("Сброс: {time}", { time: resetStr })}
          </p>
        </div>
        {onCheckStatus ? (
          <button
            type="button"
            disabled={checking}
            onClick={onCheckStatus}
            data-testid="quota-check-status"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-red-500/40 bg-background/80 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40"
          >
            <RefreshCw className={cn("h-3 w-3", checking && "animate-spin")} />
            <span>{t("Проверить статус")}</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Compact lockout banner shown directly above the composer when sending is paused until `resetsAt`. */
export function QuotaLockBanner({
  quota,
  onCheckStatus,
  checking = false,
}: {
  quota: QuotaExceededDetail;
  onCheckStatus: () => void;
  checking?: boolean;
}) {
  const { t, locale } = useI18n();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [quota.resetsAt]);

  const title = quotaScopeTitle(quota, t);
  const winLabel = quotaWindowLabel(quota.window, t);
  const resetStr = formatQuotaReset(quota.resetsAt, locale) ?? quota.resetsAt;
  const countdown = formatCountdown(quota.resetsAt, nowMs, t);

  return (
    <div
      role="alert"
      data-testid="quota-lock-banner"
      data-scope={quota.scope}
      data-window={quota.window}
      className="mb-2 flex flex-wrap items-center gap-2 rounded-2xl border border-red-500/35 bg-red-500/10 px-4 py-2.5 text-xs text-foreground"
    >
      <OctagonAlert className="h-4 w-4 shrink-0 text-danger" />
      <div className="min-w-0 flex-1 text-start">
        <span className="font-semibold text-danger">{title}.</span>{" "}
        <span className="text-foreground/85">
          {winLabel}. {t("Отправка доступна после {time}", { time: resetStr })}
          {countdown ? ` (${t("через {countdown}", { countdown })})` : ""}.
        </span>
      </div>
      <button
        type="button"
        disabled={checking}
        onClick={onCheckStatus}
        data-testid="quota-lock-check"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-red-500/40 bg-background/80 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-40"
      >
        <RefreshCw className={cn("h-3 w-3", checking && "animate-spin")} />
        <span>{t("Проверить статус")}</span>
      </button>
    </div>
  );
}
