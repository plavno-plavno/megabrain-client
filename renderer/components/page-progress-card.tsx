"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Circle, Sparkles } from "lucide-react";
import type { DialogItem } from "../../src/shared/dialog";
import {
  isSafeRasterDataUri,
  PAGE_PROGRESS_STEP_LABELS,
  PAGE_PROGRESS_STEPS,
  SpacePath,
} from "../../src/shared/page-agent";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SpiralMark } from "@/components/ui/spring-logo";

export type PageProgressDialogItem = Extract<DialogItem, { kind: "page_progress" }>;

/**
 * Inline 6-step page generation progress card rendered in personal chat and collaborative space threads.
 * Collapses into a compact summary on `done` beside `ArtifactCard` and stays expanded on `failed`.
 */
export function PageProgressCard({
  item,
  spaceId,
  className,
}: {
  item: PageProgressDialogItem;
  spaceId?: string;
  className?: string;
}) {
  const t = useT();
  const isDone = item.phase === "done";
  const isFailed = item.phase === "failed";
  const shouldCollapseByDefault = !isFailed && (item.collapsed ?? isDone);
  const [expanded, setExpanded] = useState(!shouldCollapseByDefault);
  const [thumbUri, setThumbUri] = useState<string | null>(null);

  useEffect(() => {
    if (isFailed) setExpanded(true);
    else if (item.collapsed === true) setExpanded(false);
  }, [isFailed, item.collapsed]);

  // Safely resolve optional thumbnail: either validated raster data: URI or fetched via main process (never SVG / http(s)).
  useEffect(() => {
    const raw = item.thumbnail;
    if (!raw) {
      setThumbUri(null);
      return;
    }
    if (isSafeRasterDataUri(raw)) {
      setThumbUri(raw);
      return;
    }
    if (!SpacePath.safeParse(raw).success) {
      setThumbUri(null);
      return;
    }
    const readThumb = api()?.readPageThumbnail;
    if (!readThumb) {
      setThumbUri(null);
      return;
    }
    let cancelled = false;
    void readThumb(raw, spaceId).then(
      (res) => {
        if (cancelled) return;
        if (res.ok && isSafeRasterDataUri(res.value)) setThumbUri(res.value);
        else setThumbUri(null);
      },
      () => {
        if (!cancelled) setThumbUri(null);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [item.thumbnail, spaceId]);

  const completedSet = new Set(item.completedSteps);

  if (!expanded && isDone) {
    return (
      <div
        data-testid="page-progress-card"
        data-phase={item.phase}
        data-collapsed="true"
        className={cn("anim-fade rounded-2xl border border-border bg-card/70 px-4 py-2.5 text-xs", className)}
      >
        <button
          type="button"
          onClick={() => setExpanded(true)}
          aria-expanded={false}
          data-testid="page-progress-toggle"
          className="flex w-full items-center gap-2 text-start text-muted-foreground transition-colors hover:text-foreground"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span className="font-medium text-foreground">{t("Страница создана")}</span>
          <span className="font-mono text-[11px]" data-testid="page-progress-iteration">
            {t("Итерация {current} / {max}", { current: item.iteration, max: item.maxIterations })}
          </span>
          {item.review ? (
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-emerald-300" data-testid="page-progress-review">
              VLM {item.review.overall.toFixed(1)} / 5
            </span>
          ) : null}
          <ChevronRight className="ms-auto h-3.5 w-3.5 shrink-0 rtl:rotate-180" />
        </button>
      </div>
    );
  }

  return (
    <div
      data-testid="page-progress-card"
      data-phase={item.phase}
      data-collapsed="false"
      className={cn(
        "anim-rise rounded-2xl border px-4 py-3.5 text-sm",
        isFailed ? "border-red-500/40 bg-red-500/10" : "border-border bg-card",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        {isFailed ? (
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-400" />
        ) : isDone ? (
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
        ) : (
          <Sparkles className="h-4 w-4 shrink-0 text-brand" />
        )}
        <span className="font-medium">
          {isFailed ? t("Не удалось создать страницу") : isDone ? t("Страница создана") : t("Создание страницы")}
        </span>
        <span
          data-testid="page-progress-iteration"
          className="rounded-full bg-accent px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
        >
          {t("Итерация {current} / {max}", { current: item.iteration, max: item.maxIterations })}
        </span>
        {isDone ? (
          <button
            type="button"
            onClick={() => setExpanded(false)}
            aria-expanded={true}
            data-testid="page-progress-toggle"
            title={t("Свернуть")}
            aria-label={t("Свернуть")}
            className="ms-auto rounded-full p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      {/* 6-step phase indicator */}
      <ol className="mt-3 grid grid-cols-3 gap-1.5 sm:grid-cols-6" data-testid="page-progress-steps">
        {PAGE_PROGRESS_STEPS.map((step) => {
          const done = completedSet.has(step);
          const active = !done && item.phase === step;
          const state = done ? "done" : active ? "active" : isFailed ? "failed" : "pending";
          return (
            <li
              key={step}
              data-testid="page-progress-step"
              data-step={step}
              data-state={state}
              className={cn(
                "flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs",
                done && "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
                active && "border-sky-400/50 bg-sky-500/10 text-sky-200",
                !done && !active && "border-border/70 bg-background/40 text-muted-foreground",
              )}
            >
              {done ? (
                <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
              ) : active ? (
                <SpiralMark spin className="h-3 w-3 shrink-0" />
              ) : (
                <Circle className="h-3 w-3 shrink-0 opacity-40" />
              )}
              <span className="truncate">{t(PAGE_PROGRESS_STEP_LABELS[step])}</span>
            </li>
          );
        })}
      </ol>

      {/* Metrics & untrusted message */}
      {(item.checks || item.review || item.message || thumbUri) ? (
        <div className="mt-3 flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            {item.checks || item.review ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {item.checks ? (
                  <span data-testid="page-progress-checks" className="inline-flex items-center gap-2 rounded-full border border-border bg-background/60 px-2.5 py-0.5 font-mono">
                    <span className={item.checks.errors > 0 ? "text-red-300" : "text-emerald-300"}>
                      {t("Ошибки: {n}", { n: item.checks.errors })}
                    </span>
                    <span className="text-muted-foreground">·</span>
                    <span className={item.checks.warnings > 0 ? "text-amber-200" : "text-muted-foreground"}>
                      {t("Предупреждения: {n}", { n: item.checks.warnings })}
                    </span>
                  </span>
                ) : null}
                {item.review ? (
                  <span
                    data-testid="page-progress-review"
                    className={cn(
                      "rounded-full border px-2.5 py-0.5 font-mono",
                      item.review.pass ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-amber-500/30 bg-amber-500/10 text-amber-200",
                    )}
                  >
                    VLM {item.review.overall.toFixed(1)} / 5
                  </span>
                ) : null}
              </div>
            ) : null}
            {item.message ? (
              <p
                data-testid="page-progress-message"
                className={cn("break-words text-xs leading-relaxed", isFailed ? "text-red-200" : "text-muted-foreground")}
              >
                {item.message}
              </p>
            ) : null}
          </div>
          {thumbUri ? (
            <img
              src={thumbUri}
              alt={t("Миниатюра страницы")}
              data-testid="page-progress-thumbnail"
              className="h-20 w-32 shrink-0 rounded-lg border border-border bg-background object-cover"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
