"use client";

import { useId, type ReactNode } from "react";
import { ArrowLeft, Pause, PawPrint } from "lucide-react";
import { Noli } from "@/components/ui/noli";
import { OrchestratorAvatar } from "@/components/user-avatar";
import { useT } from "@/lib/i18n";
import type { TourTarget } from "@/lib/first-tour";
import type { FirstTour } from "@/lib/use-first-tour";
import { cn } from "@/lib/utils";

interface GuideProps {
  tour: FirstTour;
  chapterTitle: string;
  message: string;
  hintLabel: string;
  hint: string;
  retry?: string;
  atlas?: string;
  pose?: "hello" | "team" | "search";
}

/** Inline companion for the training pane. The lesson supplies localized copy. */
export function TourGuide({ tour, chapterTitle, message, hintLabel, hint, retry, atlas, pose = "hello" }: GuideProps) {
  const t = useT();
  const id = useId();
  if (tour.phase !== "active") return null;
  const feedback = tour.feedback === "retry" ? retry ?? hint : tour.feedback === "hint" ? hint : null;
  const narrow = tour.scene === "readPlan" || tour.scene === "guests" || tour.scene === "review";
  return (
    <section aria-label={chapterTitle} className="rounded-2xl border border-border bg-card p-4 text-foreground">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" onClick={() => tour.send("back")}
          className="inline-flex items-center gap-1 rounded-lg p-2 text-sm hover:bg-accent">
          <ArrowLeft aria-hidden className="size-4 rtl:scale-x-[-1]" />{t("Назад")}
        </button>
        <span className="text-sm font-semibold">{chapterTitle} · {tour.chapter}/5</span>
        <button type="button" onClick={() => tour.send("pause")}
          className="rounded-lg p-2 hover:bg-accent" aria-label={t("Приостановить")} title={t("Приостановить")}>
          <Pause aria-hidden className="size-4" />
        </button>
      </div>
      <div className={cn("mt-3 flex items-center gap-3", narrow && "flex-wrap")}>
        <div className={cn("shrink-0 [&>button]:w-full", narrow ? "w-14" : "w-20")}><Noli pose={pose} /></div>
        <div className={cn("min-w-0 flex-1", narrow && "order-last basis-full")} aria-live="polite" aria-atomic="true">
          <strong className="text-sm text-brand">{t("Нолик")}</strong>
          <p className="text-sm">{message}</p>
        </div>
        <button type="button" className="ms-auto shrink-0 rounded-full border border-border bg-background p-2 text-brand hover:bg-accent"
          aria-controls={id} aria-expanded={tour.feedback === "hint"} title={hintLabel} aria-label={hintLabel}
          onClick={() => tour.send("hint")}>
          <PawPrint aria-hidden className="size-5" />
        </button>
      </div>
      <div id={id} role="status" className="text-sm">
        {feedback && <p className="mt-3 rounded-xl bg-accent p-3 text-accent-foreground">{feedback}</p>}
      </div>
      {atlas && (
        <div className="mt-3 flex items-center gap-3 border-t border-border pt-3">
          <OrchestratorAvatar />
          <p className="text-sm"><strong>{t("Атлас")}</strong> {atlas}</p>
        </div>
      )}
    </section>
  );
}

/** Only training controls can dispatch events. No click forwarding into the real workspace. */
export function TourButton({ tour, action, children, className }: {
  tour: FirstTour;
  action: TourTarget | "tryAgain";
  children: ReactNode;
  className?: string;
}) {
  const choice = action === "tryAgain";
  const active = !choice && tour.isTarget(action);
  const quiz = tour.scene === "messages" || tour.scene === "readPlan" || tour.scene === "date";
  return (
    <button type="button" disabled={tour.phase !== "active" || (!active && !(quiz && choice))}
      data-tour-action={action}
      onClick={() => tour.send(action)}
      className={cn(
        "rounded-xl px-3 py-2 text-start enabled:hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
        active && !quiz && "ring-2 ring-brand ring-offset-2 ring-offset-background",
        className,
      )}>
      {children}
    </button>
  );
}
