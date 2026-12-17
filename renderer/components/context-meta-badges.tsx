"use client";

import { AlertTriangle, Building2, Clock, Globe2, ShieldCheck } from "lucide-react";
import type { ContextLevel } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Resolves the effective context hierarchy level from an explicit level or a canonical scope identifier. */
export function inferContextLevelFromScope(
  scope?: string,
  explicit?: ContextLevel,
): ContextLevel | undefined {
  if (explicit) return explicit;
  if (!scope) return undefined;
  if (scope.startsWith("company:")) return "company";
  if (scope.startsWith("dept:")) return "department";
  if (scope.startsWith("shared:")) return "space";
  if (scope.startsWith("personal:")) return "personal";
  return undefined;
}

/** Whether a context or source has passed its expiration timestamp. */
export function isContextExpired(
  expiresAt?: string,
  explicitExpired?: boolean,
  nowMs: number = Date.now(),
): boolean {
  if (explicitExpired === true) return true;
  if (!expiresAt) return false;
  const parsed = Date.parse(expiresAt);
  return Number.isFinite(parsed) && parsed <= nowMs;
}

/** Formats an ISO timestamp as UTC `DD.MM.YYYY` for compact, timezone-stable expiry labels. */
export function formatExpiryDate(iso?: string): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = String(d.getUTCFullYear());
  return `${dd}.${mm}.${yyyy}`;
}

export interface ContextMetaBadgesProps {
  readonly level?: ContextLevel;
  readonly scope?: string;
  readonly departmentName?: string;
  readonly verified?: boolean;
  readonly expiresAt?: string;
  readonly expired?: boolean;
  /** When true, shows a compact «Актуально до DD.MM.YYYY» badge for future `expiresAt` timestamps. */
  readonly showExpiryDate?: boolean;
  /** Suppresses the level badge when the parent already shows an org-level chip/heading. */
  readonly hideLevel?: boolean;
  /** Compact size for inline chips and citation pills. */
  readonly compact?: boolean;
  /** Prefix for `data-testid` attributes (`context` by default; `citation` in citation cards). */
  readonly testIdPrefix?: "context" | "citation";
  readonly className?: string;
}

/**
 * Reusable zero-jargon governance badges («Компания»/«Департамент», «Проверено», «Устарело», expiry date).
 * Strictly CSP-safe (zero inline `style="..."`) and RTL-safe (logical padding/margins).
 */
export function ContextMetaBadges({
  level,
  scope,
  departmentName,
  verified,
  expiresAt,
  expired,
  showExpiryDate = false,
  hideLevel = false,
  compact = false,
  testIdPrefix = "context",
  className,
}: ContextMetaBadgesProps) {
  const t = useT();
  const resolvedLevel = inferContextLevelFromScope(scope, level);
  const isExpired = isContextExpired(expiresAt, expired);
  const showLevel = !hideLevel && (resolvedLevel === "company" || resolvedLevel === "department");
  const showVerified = Boolean(verified) && !isExpired;
  const expiryDate = formatExpiryDate(expiresAt);
  const showFutureExpiry = !isExpired && showExpiryDate && Boolean(expiryDate);

  if (!showLevel && !showVerified && !isExpired && !showFutureExpiry) return null;

  const badgeSize = compact ? "px-1.5 py-0.2 text-[10px]" : "px-2 py-0.5 text-[11px]";
  const iconSize = compact ? "h-2.5 w-2.5" : "h-3 w-3";

  return (
    <span className={cn("inline-flex shrink-0 flex-wrap items-center gap-1", className)}>
      {showLevel ? (
        <span
          data-testid={`${testIdPrefix}-level-badge`}
          data-context-level={resolvedLevel}
          data-citation-level={testIdPrefix === "citation" ? resolvedLevel : undefined}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-secondary/80 font-medium text-foreground/85",
            badgeSize,
          )}
        >
          {resolvedLevel === "company" ? (
            <Globe2 className={cn(iconSize, "shrink-0 text-muted-foreground")} />
          ) : (
            <Building2 className={cn(iconSize, "shrink-0 text-muted-foreground")} />
          )}
          <span className="max-w-36 truncate">
            {resolvedLevel === "company" ? t("Компания") : (departmentName || t("Департамент"))}
          </span>
        </span>
      ) : null}

      {showVerified ? (
        <span
          data-testid={`${testIdPrefix}-verified-badge`}
          title={t("Проверенный источник")}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/10 font-medium text-success",
            badgeSize,
          )}
        >
          <ShieldCheck className={cn(iconSize, "shrink-0")} />
          <span>{t("Проверено")}</span>
        </span>
      ) : null}

      {isExpired ? (
        <span
          data-testid={`${testIdPrefix}-expired-badge`}
          title={expiryDate ? t("Срок актуальности истёк {date}", { date: expiryDate }) : t("Срок актуальности истёк")}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 font-medium text-warning",
            badgeSize,
          )}
        >
          <AlertTriangle className={cn(iconSize, "shrink-0")} />
          <span>{t("Устарело")}</span>
        </span>
      ) : null}

      {showFutureExpiry && expiryDate ? (
        <span
          data-testid={`${testIdPrefix}-expires-badge`}
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/60 font-normal text-muted-foreground tabular-nums",
            badgeSize,
          )}
        >
          <Clock className={cn(iconSize, "shrink-0")} />
          <span>{t("Актуально до {date}", { date: expiryDate })}</span>
        </span>
      ) : null}
    </span>
  );
}
