"use client";

import type { Ref } from "react";
import { ArrowRight, GraduationCap, Play } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { FirstTour } from "@/lib/use-first-tour";
import { cn } from "@/lib/utils";
import { Noli } from "./ui/noli";
import { OrchestratorAvatar } from "./user-avatar";

export function TourNav({ tour, compact, ref }: { tour: FirstTour; compact: boolean; ref: Ref<HTMLButtonElement> }) {
  const t = useT();
  const paused = tour.phase === "paused";
  const label = paused ? t("Продолжить обучение") : t("Гид по Meridian");
  const Icon = paused ? Play : GraduationCap;
  return (
    <button type="button" ref={ref} data-atlas="tour" data-testid="tour-nav" title={label} aria-label={label}
      className={cn("flex items-center gap-2 rounded-lg text-start text-sm hover:bg-accent",
        compact ? "size-10 justify-center" : "min-h-9 px-3 py-1", paused && "bg-accent text-accent-foreground")}
      onClick={() => tour.send(paused ? "resume" : "start")}>
      <Icon aria-hidden className="size-4 shrink-0" />
      {!compact && <span className="grow">{label}</span>}
      {!compact && paused && <span className="text-xs">{tour.chapter}/5</span>}
    </button>
  );
}

export function TourInvite({ tour }: { tour: FirstTour }) {
  const t = useT();
  return (
    <section data-testid="tour-invite" className="anim-rise flex max-w-xl flex-col items-center gap-3">
      <div className="flex items-center justify-center gap-2">
        <Noli pose="hello" className="max-w-28" />
        <OrchestratorAvatar className="size-20" />
      </div>
      <h2 className="text-2xl font-bold tracking-tight">{t("Привет, я Нолик! А это Атлас.")}</h2>
      <p className="text-base text-muted-foreground">{t("Поможешь нам собрать приглашение? За пару минут освоишь диалоги, пространства, файлы и контексты.")}</p>
      <p className="text-sm text-muted-foreground">{t("Только примеры. Коллеги ничего не получат.")}</p>
      <div className="flex flex-wrap items-center justify-center gap-2 text-sm">
        <button type="button" data-testid="tour-start" onClick={() => tour.send("start")}
          className="flex items-center gap-2 rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground hover:opacity-90">
          {t("Начать расследование")}<ArrowRight aria-hidden className="size-4 rtl:scale-x-[-1]" />
        </button>
        <button type="button" onClick={() => tour.send("later")} className="rounded-lg p-2 hover:bg-accent">{t("Позже")}</button>
        <button type="button" onClick={() => tour.send("skip")} className="rounded-lg p-2 text-muted-foreground hover:bg-accent">{t("Пропустить обучение")}</button>
      </div>
    </section>
  );
}
