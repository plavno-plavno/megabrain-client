"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Check, CheckCircle2, ChevronDown, ChevronRight, ListTree, PanelRightOpen } from "lucide-react";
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

export function usePageThumbnail(item: PageProgressDialogItem, spaceId?: string) {
  const [thumbUri, setThumbUri] = useState<string | null>(null);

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

  return thumbUri;
}

/**
 * Inline 6-step page generation progress card rendered in personal chat and collaborative space threads.
 * Collapses into a compact summary on `done` beside `ArtifactCard` and stays expanded on `failed`.
 */
export function PageProgressCard({
  item,
  spaceId,
  className,
  onInspect,
}: {
  item: PageProgressDialogItem;
  spaceId?: string;
  className?: string;
  onInspect?: () => void;
}) {
  const t = useT();
  const isDone = item.phase === "done";
  const isFailed = item.phase === "failed";
  const shouldCollapseByDefault = !isFailed && (item.collapsed ?? isDone);
  const [expanded, setExpanded] = useState(!shouldCollapseByDefault);
  const thumbUri = usePageThumbnail(item, spaceId);
  useEffect(() => {
    if (isFailed) setExpanded(true);
    else if (item.collapsed === true) setExpanded(false);
  }, [isFailed, item.collapsed]);

  const stepLabels = { ...PAGE_PROGRESS_STEP_LABELS, generate: "Сборка", behavior: "Тесты", visual: "Дизайн" };
  const completedSet = new Set(item.completedSteps);
  const timeline = item.history?.filter(entry => entry.iteration === item.iteration) ?? [];
  const firstTest = timeline.find(entry => entry.phase === "check" || entry.phase === "behavior");
  const steps = [...PAGE_PROGRESS_STEPS];
  if (firstTest?.phase === "check" || (!firstTest && !completedSet.has("behavior") && item.phase !== "behavior")) {
    steps.splice(3, 2, "check", "behavior");
  }
  const current = isFailed ? timeline.findLast(entry => entry.phase !== "failed")?.phase : item.phase;
  const sections = item.plan?.sections;
  const thumbnail = thumbUri && (
    <img src={thumbUri} alt={t("Миниатюра страницы")} data-testid="page-progress-thumbnail"
      className="h-14 w-24 rounded-lg border border-border bg-background object-cover object-top shadow-sm" />
  );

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
          onClick={() => { setExpanded(true); onInspect?.(); }}
          aria-expanded={false}
          data-testid="page-progress-toggle"
          className="flex w-full items-center gap-2 text-start text-muted-foreground transition-colors hover:text-foreground"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
          <span className="font-medium text-foreground">{t("Страница создана")}</span>
          <span className="font-mono text-[11px]" data-testid="page-progress-iteration">
            {t("Итерация {current} / {max}", { current: item.iteration, max: item.maxIterations })}
          </span>
          {item.review ? (
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-success" data-testid="page-progress-review">
              VLM {item.review.overall.toFixed(1)} / 5
            </span>
          ) : null}
          <ChevronRight className="ms-auto h-3.5 w-3.5 shrink-0 rtl:rotate-180" />
        </button>
      </div>
    );
  }

  return (
    <section
      data-testid="page-progress-card"
      data-phase={item.phase}
      data-collapsed="false"
      className={cn(
        "anim-rise @container min-w-0 overflow-hidden rounded-2xl border bg-card text-sm shadow-sm",
        isFailed ? "border-danger/35" : "border-border/75",
        className,
      )}
    >
      <div className="flex items-center gap-3 px-4 pt-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-border/60 bg-background">
          {isFailed ? <AlertTriangle className="size-5 text-danger" /> : isDone ?
            <CheckCircle2 className="size-5 text-success" /> : <SpiralMark spin tone="current" className="size-6 text-brand" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 text-xs font-medium text-muted-foreground">
            <span className={cn(isFailed && "text-danger")}>
              {isFailed ? t("Не удалось создать страницу") : isDone ? t("Страница создана") : t("Создание страницы")}
            </span>
            <span data-testid="page-progress-iteration" className="tabular-nums">
              {t("Итерация {current} / {max}", { current: item.iteration, max: item.maxIterations })}
            </span>
          </div>
          <h3 className="mt-0.5 line-clamp-2 text-[0.94rem] font-semibold leading-snug [overflow-wrap:anywhere]">
            {item.plan?.title || (item.phase === "snapshot" ? t("Сохранение…") :
              isFailed || isDone ? t("Ход сборки") : t(stepLabels[item.phase]))}
          </h3>
        </div>
        {isDone && <button type="button" onClick={() => setExpanded(false)} aria-expanded="true"
          data-testid="page-progress-toggle" aria-label={t("Свернуть")} className="rounded-lg p-1 hover:bg-accent">
          <ChevronDown className="size-4" />
        </button>}
      </div>

      <ol className="mx-4 mt-4 flex gap-1.5" data-testid="page-progress-steps" aria-label={t("Ход сборки")}>
        {steps.map(step => {
          const problem = (step === "check" && !!item.checks?.errors) ||
            (step === "behavior" && item.behavior && item.behavior.passed < item.behavior.total) ||
            (step === "visual" && item.review && !item.review.pass);
          const state = isDone ? "done" : problem || (isFailed && current === step) ? "failed"
            : completedSet.has(step) ? "done"
            : current === step ? "active" : "pending";
          const label = t(stepLabels[step]);
          return (
            <li key={step} data-testid="page-progress-step" data-step={step} data-state={state}
              aria-current={state === "active" ? "step" : undefined} title={label}
              className={cn("min-w-0 flex-1 text-xs", state === "active" ? "font-semibold text-brand" :
                state === "failed" ? "text-danger" : "text-muted-foreground")}>
              <div className={cn("h-1.5 rounded-full transition-colors duration-500",
                state === "done" ? "bg-success/80" : state === "active" ? "bg-brand motion-safe:animate-pulse" :
                  state === "failed" ? "bg-danger" : "bg-foreground/10")} />
              <span className="mt-2 flex min-w-0 items-center gap-0.5">
                {state === "done" && <Check className="hidden size-3 shrink-0 text-success @[36rem]:block" />}
                <span className="sr-only @[28rem]:not-sr-only @[28rem]:truncate">{label}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <div className="mx-4 my-3 flex items-start gap-3">
        <div className="min-w-0 flex-1" role="status">
          {item.plan && !isFailed && !isDone && item.phase !== "snapshot" &&
            <div className="mb-1 text-xs font-semibold text-brand @[28rem]:hidden">{t(stepLabels[item.phase])}</div>}
          {item.message && <p data-testid="page-progress-message"
            className={cn("whitespace-pre-line text-[0.83rem] leading-relaxed [overflow-wrap:anywhere]",
              isFailed ? "text-danger" : "line-clamp-3 text-foreground")}>{item.message}</p>}
          {(item.checks || item.behavior || item.review) && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
              {item.checks && <span data-testid="page-progress-checks" className="inline-flex flex-wrap gap-x-3">
                <span className={item.checks.errors ? "text-danger" : "text-success"}>{t("Ошибки: {n}", { n: item.checks.errors })}</span>
                <span className={item.checks.warnings ? "text-warning" : ""}>{t("Предупреждения: {n}", { n: item.checks.warnings })}</span>
              </span>}
              {item.behavior && <PageScenarioCount result={item.behavior} />}
              {item.review && <span data-testid="page-progress-review" className={item.review.pass ? "text-success" : "text-warning"}>
                VLM {item.review.overall.toFixed(1)} / 5
              </span>}
            </div>
          )}
        </div>
        {thumbnail && (onInspect ? <button type="button" onClick={onInspect} aria-label={t("Предпросмотр")}
          className="shrink-0 rounded-lg transition hover:ring-2 hover:ring-brand/40">{thumbnail}</button> : thumbnail)}
      </div>
      {(!!sections?.length || onInspect) && (
        <div className="relative border-t border-border/70 bg-background/50 px-4 py-2.5 text-xs font-medium">
          {onInspect && <button type="button" onClick={onInspect} data-testid="page-progress-inspect"
            className="float-end inline-flex items-center gap-1.5 rounded-md text-brand hover:underline">
            <PanelRightOpen className="size-4" /> {t("Ход сборки")}
          </button>}
          {sections?.length ? <details className="group">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1.5 text-muted-foreground hover:text-foreground">
              <ListTree className="size-4" /> {t("План")} · {sections.length}
              <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
            </summary>
            <ol className="mt-3 space-y-2 border-s border-border ps-3">
              {sections.map((title, i) => <li key={i} className="flex gap-2 [overflow-wrap:anywhere]">
                <span className="font-mono text-muted-foreground">{String(i + 1).padStart(2, "0")}</span>{title}
              </li>)}
            </ol>
          </details> : <div className="h-4" />}
        </div>
      )}
    </section>
  );
}

export function PageScenarioCount({ result }: { result: NonNullable<PageProgressDialogItem["behavior"]> }) {
  const t = useT();
  return (
    <span className={result.passed === result.total ? "text-success" : "text-danger"}>
      {t("Сценарии {passed} из {total}", result)}
    </span>
  );
}
