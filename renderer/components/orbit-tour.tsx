"use client";

import { useLayoutEffect, useRef } from "react";
import { ArrowUp, CalendarDays, Check, FileText, FolderOpen, GraduationCap, Hash, Layers, MessageSquare, Plus, Sparkles, Users, X } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { FirstTour } from "@/lib/use-first-tour";
import { cn } from "@/lib/utils";
import { FilePreviewPane } from "./markdown-preview";
import { orbitCopy } from "./orbit-copy";
import { TourButton, TourGuide } from "./tour-guide";

const card = "flex w-full items-center gap-3 border border-border bg-card p-4";
const primary = "inline-flex items-center justify-center gap-2 bg-primary font-semibold text-primary-foreground enabled:hover:bg-primary/90";

function Sources({ tour }: { tour: FirstTour }) {
  const t = useT();
  return (
    <div className="grid gap-4 rounded-2xl border border-border p-5">
      <h3 className="flex items-center gap-2 font-semibold"><Layers className="size-5 text-brand" />{t("Показ")}</h3>
      <p className="text-sm text-muted-foreground">{t("Источники ({count})", { count: Number(tour.hasFile) + Number(tour.hasThread) })}</p>
      <div className="flex flex-wrap items-center gap-3">
        <FileText className="size-4" /><span className="grow">{t("План показа.docx")}</span>
        {tour.hasFile ? <Check className="size-5 text-success" /> : <TourButton tour={tour} action="addFile">{t("+ Файл")}</TourButton>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Hash className="size-4" /><span className="grow">{t("показ")}</span>
        {tour.hasThread ? <Check className="size-5 text-success" /> : <TourButton tour={tour} action="addThread">{t("+ Тред")}</TourButton>}
      </div>
    </div>
  );
}

function Exercise({ tour }: { tour: FirstTour }) {
  const t = useT();
  const { scene } = tour;
  const task = t("Подготовь приглашение на показ «Орбиты»");
  const change = t("Перенесли показ с четверга на пятницу, 15:00. Позовите обе команды.");
  const plan = t("План показа.docx");
  const guests = t("Дизайн и продажи");
  const thursday = t("Четверг");
  const friday = t("Пятница");
  const monday = t("Понедельник");
  const tuesday = t("Вторник");
  const ira = t("Ира");
  const lev = t("Лев");
  switch (scene) {
    case "prompt": return <TourButton tour={tour} action="choosePrompt" className={card}><Sparkles className="size-5 shrink-0 text-brand" />{task}</TourButton>;
    case "composer": case "dialog": case "attached": return (
      <div className="space-y-5 rounded-2xl border border-input bg-background p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="rounded-lg bg-muted px-3 py-2">{t("Этот чат")}</span>
          {scene === "dialog" && <TourButton tour={tour} action="openPicker" className="inline-flex items-center gap-2"><Plus className="size-4" />{t("Подключить контекст")}</TourButton>}
          {tour.attached && <span className="inline-flex items-center gap-2 rounded-lg bg-accent px-3 py-2 text-accent-foreground"><Check className="size-4" />{t("Показ")}</span>}
        </div>
        {scene === "composer" ? <div className="flex items-center justify-between gap-2">
          {task}
          <TourButton tour={tour} action="sendExample" className={primary}><ArrowUp className="size-5" /><span className="sr-only">{t("Отправить")}</span></TourButton>
        </div> : tour.attached ?
          <TourButton tour={tour} action="requestDraft" className={primary}>{t("Собери приглашение по этим источникам")}</TourButton>
          : <p className="text-muted-foreground">{t("Напишите Атласу…")}</p>}
      </div>
    );
    case "space": return <div className="ms-auto w-fit rounded-2xl bg-accent px-4 py-3 text-accent-foreground">{task}</div>;
    case "threads": return <TourButton tour={tour} action="openThread" className={card}><Hash className="size-5" />{t("показ")}</TourButton>;
    case "messages": case "files": return (
      <div className="grid gap-3">
        <h3 className="font-semibold">#{t("показ")}</h3>
        <TourButton tour={tour} action="tryAgain" className={card}>
          <span><strong>{ira}</strong> · {monday}<br />{t("План показа уже в файлах.")}</span>
        </TourButton>
        <TourButton tour={tour} action="findReschedule" className={card}>
          <span className="grow"><strong>{lev}</strong> · {tuesday}<br />{change}</span>
          {tour.hasTime && <Check className="size-5 text-success" />}
        </TourButton>
      </div>
    );
    case "plan": case "draft": return (
      <TourButton tour={tour} action={scene === "plan" ? "openPlan" : "openDraft"} className={card}>
        <FileText className="size-6 text-brand" />{scene === "plan" ? plan : t("Приглашение.docx")}
      </TourButton>
    );
    case "readPlan": return <div className="grid gap-3">
      <TourButton tour={tour} action="tryAgain" className={card}>{t("Дата")}</TourButton>
      <TourButton tour={tour} action="chooseGuests" className={card}>{t("Список гостей")}</TourButton>
    </div>;
    case "guests": return <TourButton tour={tour} action="closePlan" className={primary}><X className="size-4" />{t("Закрыть")}</TourButton>;
    case "contexts": return null;
    case "newContext": return <TourButton tour={tour} action="newContext" className={primary}><Plus className="size-4" />{t("Новый контекст")}</TourButton>;
    case "nameContext": return <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{t("Название контекста")}</p>
      <p className="rounded-xl border border-input p-3">{t("Показ")}</p>
      <TourButton tour={tour} action="createContext" className={primary}>{t("Создать")}</TourButton>
    </div>;
    case "sources": case "fileOnly": case "threadOnly": case "both": return <Sources tour={tour} />;
    case "picker": case "selected": return <div className="grid gap-4 rounded-xl border border-border p-5">
      <h3 className="font-semibold">{t("Выберите контекст")}</h3>
      <p>{t("Назначение: {target}", {target: t("Этот чат")})}</p>
      {scene === "picker" ? <TourButton tour={tour} action="selectContext" className={card}>
        <Layers className="size-5 text-brand" />{t("Показ")} · {t("Источники ({count})", { count: 2 })}
      </TourButton> : <><Sources tour={tour} /><TourButton tour={tour} action="attachContext" className={primary}>{t("Подключить")}</TourButton></>}
    </div>;
    case "date": return <div className="grid gap-4">
      <p><strong>{plan} · {monday}</strong><br />{thursday}, 15:00 · {guests}</p>
      <p><strong>{lev} · {tuesday}</strong><br />{change}</p>
      <div className="flex gap-4">
        <TourButton tour={tour} action="tryAgain" className={card}>{thursday}</TourButton>
        <TourButton tour={tour} action="chooseFriday" className={card}>{friday}</TourButton>
      </div>
    </div>;
    case "review": return <div className="grid justify-items-center gap-4">
      <img src="/media/emoji-party.webp" alt="" className="size-24 object-contain motion-safe:anim-rise" />
      <TourButton tour={tour} action="finish" className={primary}>{t("Вернуться к работе")}</TourButton>
    </div>;
    case "reward": return null;
  }
}

export function OrbitTour({ tour }: { tour: FirstTour }) {
  const t = useT();
  const { scene, chapter, send } = tour;
  const copy = orbitCopy(t, scene);
  const doc = scene === "readPlan" || scene === "guests" || scene === "review";
  const draft = scene === "review";
  const space = chapter === 2 || chapter === 3 || (chapter === 4 && !tour.path.includes("dialog"));
  const chapterTitle = [t("Диалог"), t("Пространства"), t("Файлы"), t("Контексты"), t("Приглашение")][chapter - 1]!;
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "nearest" });
  }, [scene]);

  const navItem = "flex w-full items-center gap-2 text-sm disabled:opacity-70";
  const tab = "inline-flex items-center gap-2 text-sm";
  return (
    <main data-testid="orbit-tour" data-scene={scene} data-page-preview-occlude="true"
      className="flex h-full flex-col bg-background text-foreground"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          send(tour.feedback === "hint" ? "hint" : "pause");
        }
      }}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-5 py-3">
        <span className="inline-flex items-center gap-2 rounded-full bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground">
          <GraduationCap className="size-5" />{t("Учебный режим")}
        </span>
        <span className="text-sm text-muted-foreground">{t("Только примеры. Коллеги ничего не получат.")}</span>
        <button type="button" data-testid="tour-exit" className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-muted"
          onClick={() => send("pause")}><X className="size-4" />{t("Выйти из гида")}</button>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="flex w-48 shrink-0 flex-col gap-3 overflow-y-auto bg-sidebar p-4 lg:w-60">
          <div className="mb-3 flex items-center gap-2 text-lg font-bold" dir="ltr">
            <img src="/media/meridian-icon.png" alt="" className="size-7" />meridian0
          </div>
          <TourButton tour={tour} action="openDialog" className={cn(navItem, !space && "bg-accent text-accent-foreground")}>
            <MessageSquare className="size-4" />{t("Диалог")}
          </TourButton>
          <p className="mt-3 text-xs font-semibold text-muted-foreground">{t("Пространства")}</p>
          <TourButton tour={tour} action="openSpace" className={cn(navItem, space && "bg-accent text-accent-foreground")}>
            <span className="size-4 shrink-0 rounded-full bg-linear-to-br from-orange-300 to-rose-500" />{t("Орбита")}
          </TourButton>
          <div className="mt-auto grid gap-3 rounded-xl bg-background/75 p-3 text-xs" data-testid="tour-clues">
            <strong className="flex justify-between">{t("Улики")}<span>{Number(tour.hasTime) + Number(tour.hasGuests)}/2</span></strong>
            <span className="flex items-center gap-2"><CalendarDays className="size-4 shrink-0" />
              {tour.hasTime ? t("Пятница") + ", 15:00" : t("Время")}</span>
            <span className="flex items-center gap-2"><Users className="size-4 shrink-0" />
              {tour.hasGuests ? t("Дизайн и продажи") : t("Список гостей")}</span>
          </div>
        </aside>
        <div data-testid="tour-split" className="preview-split relative flex min-w-0 flex-1 overflow-clip rtl:flex-row-reverse">
          <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
            <div className={cn("mx-auto my-auto grid w-full max-w-3xl gap-5 p-5", !doc && "lg:p-10")}>
              <h1 ref={heading} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">
                {space ? t("Орбита") : t("Личный диалог")}
              </h1>
              <TourGuide tour={tour} chapterTitle={chapterTitle} message={copy.message} atlas={copy.atlas}
                hintLabel={t("Подсказка Нолика")} hint={copy.hint ?? t("Выбери «{action}».", { action: copy.target ?? "" })}
                pose={chapter === 2 ? "team" : chapter === 3 || scene === "date" ? "search" : "hello"} />
              {space && scene !== "space" && !doc && (
                <div className="flex flex-wrap gap-2 border-b border-border pb-3">
                  <span className={cn(tab, "px-3 py-2", chapter === 2 && "font-semibold text-brand")}>
                    <MessageSquare className="size-4" />{t("Треды")}
                  </span>
                  <TourButton tour={tour} action="openFiles" className={cn(tab, chapter === 3 && "font-semibold text-brand")}>
                    <FolderOpen className="size-4" />{t("Файлы и ресурсы")}
                  </TourButton>
                  <TourButton tour={tour} action="openContexts" className={cn(tab, chapter === 4 && scene !== "contexts" && "font-semibold text-brand")}>
                    <Layers className="size-4" />{t("Контексты")}
                  </TourButton>
                </div>
              )}
              <div className="min-w-0"><Exercise tour={tour} /></div>
            </div>
          </div>
          {doc && <FilePreviewPane lesson={{
            name: draft ? t("Приглашение.docx") : t("План показа.docx"),
            body: <>
              <p className="text-sm font-semibold text-brand">{t("Орбита")} · {draft ? t("Приглашение") : t("Понедельник")}</p>
              <h2 className="border-b-2 border-brand pb-4 font-serif text-3xl font-semibold">{draft ? t("Приглашение") : t("План показа")}</h2>
              {draft ? <p className="font-serif text-xl">{t("Команды дизайна и продаж, ждём вас на показе «Орбиты» в пятницу в 15:00!")}</p> :
                <><p><strong>{t("Дата")}</strong><br />{t("Четверг")}, 15:00</p>
                  <p><strong>{t("Список гостей")}</strong><br />{t("Дизайн и продажи")}</p></>}
            </>,
          }} onClose={() => send(draft ? "finish" : scene === "guests" ? "closePlan" : "back")} />}
        </div>
      </div>
    </main>
  );
}
