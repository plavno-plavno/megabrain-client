"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, CircleAlert, Monitor, X, ZoomIn, ZoomOut } from "lucide-react";
import type { DialogItem } from "../../src/shared/dialog";
import { isSafeRasterDataUri, PAGE_PROGRESS_STEP_LABELS, type PageProgressPhase } from "../../src/shared/page-agent";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SpiralMark } from "@/components/ui/spring-logo";
import { PageScenarioCount, usePageThumbnail, type PageProgressDialogItem } from "./page-progress-card";

export interface PageBuildPaneProps {
  progress: PageProgressDialogItem;
  spaceId?: string;
  onClose: () => void;
}

/** Keep the selected run live. Closing it silences subsequent updates for that run. */
export function usePageBuildPreview(items: readonly DialogItem[]) {
  const builds = items.filter((it): it is PageProgressDialogItem => it.kind === "page_progress");
  const latest = builds[builds.length - 1];
  const [selection, setSelection] = useState<{ latest?: string; runId?: string }>({});
  const active = latest && latest.phase !== "done" && latest.phase !== "failed";
  const id = selection.latest === latest?.runId ? selection.runId : active ? latest.runId : undefined;
  // Retain the pane on completion only when this client observed the active build.
  useEffect(() => {
    if (active && latest.runId !== selection.latest) setSelection({ latest: latest.runId, runId: latest.runId });
  }, [active, latest?.runId, selection.latest]);
  return {
    item: builds.find((it) => it.runId === id),
    open: (runId: string) => setSelection({ latest: latest?.runId, runId }),
    close: () => setSelection({ latest: latest?.runId }),
  };
}

export function PageBuildPane({ progress: item, spaceId, onClose }: PageBuildPaneProps) {
  const t = useT();
  const page = usePageThumbnail(item, spaceId);
  const hover = item.hoverThumbnail && isSafeRasterDataUri(item.hoverThumbnail) ? item.hoverThumbnail : null;
  const [showHover, setShowHover] = useState(false);
  const [zoom, setZoom] = useState(false);
  const image = hover && (showHover || !page) ? hover : page;
  const done = item.phase === "done";
  const failed = item.phase === "failed";
  const phaseLabel = (phase: PageProgressPhase) => phase === "done" ? t("Страница создана")
    : phase === "failed" ? t("Не удалось создать страницу") : phase === "snapshot" ? t("Сохранение…") : t(PAGE_PROGRESS_STEP_LABELS[phase]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);
  const history = item.history ?? [];
  return (
    <aside data-testid="page-build-pane" aria-label={t("Ход сборки")}
      className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-l border-border bg-card">
      <header className="flex items-center gap-3 border-b border-border px-5 py-4">
        {failed ? <CircleAlert className="size-5 text-danger" /> : done ? <CheckCircle2 className="size-5 text-success" /> : <SpiralMark spin className="size-5 text-brand" />}
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{t("Ход сборки")}</h2>
          <p className="text-xs text-muted-foreground">{phaseLabel(item.phase)} · {t("Итерация {current} / {max}", { current: item.iteration, max: item.maxIterations })}</p>
        </div>
        <button type="button" aria-label={t("Закрыть")} onClick={onClose} className="rounded-lg p-2 hover:bg-accent"><X className="size-5" /></button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {image ? (
          <figure>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <figcaption className="me-auto text-xs font-medium text-muted-foreground">
                {t("Снимок сборки №{n}", { n: image === hover ? item.iteration : item.thumbnailIteration ?? item.iteration })}
              </figcaption>
            {page && hover && (
              <div className="inline-flex rounded-lg bg-accent p-1 text-xs">
                {[false, true].map((isHover) => (
                  <button type="button" key={String(isHover)} aria-pressed={showHover === isHover}
                    className={cn("rounded-md px-3 py-1.5", showHover === isHover ? "bg-card font-medium shadow-sm" : "text-muted-foreground")}
                    onClick={() => setShowHover(isHover)}>
                    {isHover ? t("При наведении") : t("Страница")}
                  </button>
                ))}
              </div>
            )}
              <button type="button" onClick={() => setZoom(!zoom)} aria-pressed={zoom}
                aria-label={zoom ? t("По ширине") : t("Увеличить")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1.5 text-xs hover:bg-accent">
                {zoom ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
                {zoom ? t("По ширине") : "100%"}
              </button>
            </div>
            <div className="max-h-[62vh] overflow-auto rounded-xl border border-border bg-background shadow-sm" tabIndex={0}>
              <img src={image} alt={t("Миниатюра страницы")}
                className={cn("mx-auto block h-auto", zoom ? "w-auto max-w-none" : "w-full")} />
            </div>
          </figure>
        ) : !failed && !done ? (
          <div className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border bg-background/50 p-6 text-center text-sm text-muted-foreground">
            <Monitor className="size-7" /> {t("Снимок появится после первой успешной сборки")}
          </div>
        ) : null}
        <div className="my-4 flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
          {item.checks && <>
            <span className={item.checks.errors ? "text-danger" : "text-success"}>{t("Ошибки: {n}", { n: item.checks.errors })}</span>
            <span>{t("Предупреждения: {n}", { n: item.checks.warnings })}</span>
          </>}
          {item.behavior && <PageScenarioCount result={item.behavior} />}
          {item.review && <span className={item.review.pass ? "text-success" : "text-warning"}>VLM {item.review.overall.toFixed(1)} / 5</span>}
        </div>
        <ol className="divide-y divide-border">
          {[...history].reverse().map((entry, index) => (
            <li key={history.length - index} className="flex items-start gap-3 py-3">
              <span className="min-w-8 rounded-md bg-accent py-1 text-center font-mono text-xs">{entry.iteration ? "#" + entry.iteration : "–"}</span>
              <div className="min-w-0">
                <p className={cn("text-xs font-medium", entry.phase === "failed" ? "text-danger" : index ? "text-muted-foreground" : "text-brand")}>{phaseLabel(entry.phase)}</p>
                <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed">{entry.message}</p>
              </div>
            </li>
          ))}
        </ol>
        {!history.length && item.message && <p className="break-words text-sm">{item.message}</p>}
      </div>
    </aside>
  );
}
