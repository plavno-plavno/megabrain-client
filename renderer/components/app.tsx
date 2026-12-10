"use client";

import { useCallback, useEffect, useReducer, useRef, useState, type FormEvent, type ReactNode } from "react";
import { applyDialogEvent, emptyDialog, type DialogState } from "../../src/shared/dialog";
import { PERSONAL_STREAM_KEY } from "../../src/shared/spaces";
import type { AppStatus, AttachmentEvent, RootView } from "../../src/shared/ui";
import { ConversationsNav } from "@/components/conversations";
import { FilePreviewPane, isTextPreviewablePath } from "@/components/markdown-preview";
import { ArtifactCard, AttachmentChip, extractTransferFiles, SentAttachments, SpaceFilesPage, useFileDrop, useSpaceFileActions } from "@/components/space-files";
import { SpacesNav } from "@/components/spaces-nav";
import { SpaceWorkspace } from "@/components/space-workspace";
import { Button } from "@/components/ui/button";
import { api, type OpEntry, type UiEvent, type UiSnapshot } from "@/lib/api";
import { Markdown } from "@/lib/markdown";
import { useI18n, useT } from "@/lib/i18n";
import { MaskedHeading, RollingText } from "@/components/ui/rolling-text";
import { SpiralMark, SpringLogo } from "@/components/ui/spring-logo";
import { useSmoothScroll } from "@/lib/smooth-scroll";
import { Page } from "@/components/page";
import { NotificationPrompt, Settings } from "@/components/notifications";
import { cn } from "@/lib/utils";
import {
  ArrowUp,
  Bell,
  CircleCheck,
  CircleX,
  FileText,
  FolderOpen,
  HardDrive,
  ListChecks,
  LogOut,
  Paperclip,
  MessageSquare,
  Plus,
  RotateCw,
  ScrollText,
  ShieldCheck,
  ArrowUpRight,
  Square,
  TriangleAlert,
  X,
} from "lucide-react";

interface State {
  status: AppStatus | null;
  dialog: DialogState;
  dialogs: Record<string, DialogState>;
  roots: readonly RootView[];
  filesEnabled: boolean;
  error: string | null;
  /** Вложения в поле ввода, ещё не отправленные. */
  attachments: readonly AttachmentEvent[];
  spacesVersion: number;
  spaceNotice: string | null;
}

type Action =
  | { kind: "snapshot"; s: UiSnapshot }
  | UiEvent
  | { kind: "thread.dialog"; streamKey: string; dialog: DialogState }
  | { kind: "attachments.remove"; id: string }
  | { kind: "attachments.clear"; streamKey?: string }
  | { kind: "spaceNotice.clear" };

function reduce(s: State, a: Action): State {
  switch (a.kind) {
    case "snapshot": {
      const dialogs = { [PERSONAL_STREAM_KEY]: a.s.dialog, ...(a.s.dialogs ?? {}) };
      return { ...s, status: a.s.status, dialog: dialogs[PERSONAL_STREAM_KEY], dialogs, roots: a.s.roots, filesEnabled: a.s.filesEnabled };
    }
    case "status":
      return { ...s, status: a.status };
    case "dialog": {
      const key = a.streamKey ?? PERSONAL_STREAM_KEY;
      const nextDialog = applyDialogEvent(s.dialogs[key] ?? emptyDialog(), a.event);
      const dialogs = { ...s.dialogs, [key]: nextDialog };
      return { ...s, dialogs, ...(key === PERSONAL_STREAM_KEY ? { dialog: nextDialog } : {}) };
    }
    case "dialog.reset": {
      if (a.streamKey) {
        const nextDialogs = { ...s.dialogs };
        delete nextDialogs[a.streamKey];
        if (a.streamKey === PERSONAL_STREAM_KEY) {
          nextDialogs[PERSONAL_STREAM_KEY] = emptyDialog();
          return { ...s, dialog: emptyDialog(), dialogs: nextDialogs };
        }
        return { ...s, dialogs: nextDialogs };
      }
      return { ...s, dialog: emptyDialog(), dialogs: { [PERSONAL_STREAM_KEY]: emptyDialog() } };
    }
    case "thread.dialog": {
      const existing = s.dialogs[a.streamKey];
      const next = a.dialog.items.length === 0 && existing && existing.items.length > 0 ? existing : a.dialog;
      const dialogs = { ...s.dialogs, [a.streamKey]: next };
      return { ...s, dialogs, ...(a.streamKey === PERSONAL_STREAM_KEY ? { dialog: next } : {}) };
    }
    case "conversations":
      return s;
    case "spaces.updated":
      return { ...s, spacesVersion: s.spacesVersion + 1 };
    case "space.revoked":
      return {
        ...s,
        spacesVersion: s.spacesVersion + 1,
        ...(a.reason !== "role_changed" ? { spaceNotice: "Доступ к выбранному пространству был отозван или оно архивировано." } : {}),
      };
    case "spaceNotice.clear":
      return { ...s, spaceNotice: null };
    case "roots":
      return { ...s, roots: a.roots, filesEnabled: a.filesEnabled };
    case "error":
      return { ...s, error: a.message };
    case "language":
      return s;
    case "attachment": {
      // Событие о вложении, уже убранном пользователем, его не возвращает.
      const i = s.attachments.findIndex((x) => x.id === a.id);
      if (i === -1) return a.state === "uploading" || a.state === "failed" ? { ...s, attachments: [...s.attachments, a] } : s;
      const next = [...s.attachments];
      next[i] = a;
      return { ...s, attachments: next };
    }
    case "attachments.remove":
      return { ...s, attachments: s.attachments.filter((x) => x.id !== a.id) };
    case "attachments.clear":
      return {
        ...s,
        attachments: s.attachments.filter((x) => {
          if (!a.streamKey || a.streamKey === PERSONAL_STREAM_KEY) {
            return x.streamKey !== undefined && x.streamKey !== PERSONAL_STREAM_KEY;
          }
          return x.streamKey !== a.streamKey;
        }),
      };
  }
}

const CONNECTION: Record<AppStatus["connection"], { text: string; tone: string }> = {
  idle: { text: "Нет соединения", tone: "bg-muted-foreground" },
  connecting: { text: "Подключение…", tone: "bg-amber-400 animate-pulse" },
  online: { text: "На связи", tone: "bg-emerald-400" },
  offline: { text: "Нет связи", tone: "bg-red-400" },
  cert_error: { text: "Ошибка сертификата сервера", tone: "bg-red-400" },
  unauthorized: { text: "Сессия недействительна", tone: "bg-red-400" },
};

const TASK_STATUS: Record<string, string> = {
  running: "Выполняется",
  waiting_approval: "Ждёт согласования",
  completed: "Завершена",
  failed: "Ошибка",
  cancelled: "Отменена",
  expired: "Истекла",
  paused: "Приостановлена",
};
const FINAL = new Set(["completed", "failed", "cancelled", "expired"]);

type PersonalScreen = "dialog" | "files" | "folders" | "log" | "settings";
type Screen = PersonalScreen | { kind: "space"; spaceId: string };

const NAV: readonly { key: PersonalScreen; label: string; icon: typeof MessageSquare }[] = [
  { key: "dialog", label: "Диалог", icon: MessageSquare },
  { key: "files", label: "Файлы", icon: HardDrive },
  { key: "folders", label: "Папки", icon: FolderOpen },
  { key: "log", label: "Журнал", icon: ScrollText },
  { key: "settings", label: "Уведомления", icon: Bell },
];

export function App() {
  const [s, dispatch] = useReducer(reduce, {
    status: null,
    dialog: emptyDialog(),
    dialogs: { [PERSONAL_STREAM_KEY]: emptyDialog() },
    roots: [],
    filesEnabled: true,
    error: null,
    attachments: [],
    spacesVersion: 0,
    spaceNotice: null,
  });
  const t = useT();
  const [screen, setScreen] = useState<Screen>("dialog");
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const handleThreadLoaded = useCallback((streamKey: string, dialog: DialogState) => {
    dispatch({ kind: "thread.dialog", streamKey, dialog });
  }, []);
  const handleRemoveAttachment = useCallback((id: string) => dispatch({ kind: "attachments.remove", id }), []);
  const handleThreadSent = useCallback((streamKey: string) => dispatch({ kind: "attachments.clear", streamKey }), []);
  // Переход после входа: экран входа «разлетается» (leaving), затем интерфейс проявляется (entered).
  const [leaving, setLeaving] = useState(false);
  const [entered, setEntered] = useState(false);
  const wasSignedOut = useRef<boolean | null>(null);
  const ready = s.status !== null;
  const signedIn = s.status?.session.state === "signed_in";
  useEffect(() => {
    if (!ready) return;
    if (!signedIn) {
      wasSignedOut.current = true;
      setEntered(false);
      return;
    }
    if (!wasSignedOut.current) {
      wasSignedOut.current = false;
      return;
    }
    wasSignedOut.current = false;
    const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    setLeaving(true);
    const timer = setTimeout(
      () => {
        setLeaving(false);
        setEntered(true);
      },
      reduce ? 0 : 950,
    );
    return () => clearTimeout(timer);
  }, [ready, signedIn]);

  useEffect(() => {
    const a = api();
    if (!a) return;
    const off = a.onEvent((e) => {
      if (e.kind === "space.revoked" && e.reason !== "role_changed") {
        const cur = screenRef.current;
        if (typeof cur === "object" && cur.spaceId === e.spaceId) setScreen("dialog");
      }
      dispatch(e);
    });
    void a.getState().then((snap) => dispatch({ kind: "snapshot", s: snap }));
    return off;
  }, []);

  if (!s.status) return null;
  if (!signedIn || leaving) return <Login status={s.status} leaving={leaving} />;

  const active = Object.values(s.dialog.tasks).filter((k) => !FINAL.has(k.status));
  const email = s.status.session.email ?? "";
  const conn = CONNECTION[s.status.connection];

  return (
    <div className={cn("flex h-full bg-background text-foreground", entered && "anim-enter")}>
      <aside className="flex w-64 shrink-0 flex-col border-e border-border bg-sidebar">
        <div className="flex items-center gap-2 px-4 pt-4 pb-3">
          <SpringLogo compact className="h-7 w-7" />
          <VideoWordmark compact />
        </div>
        <nav className="relative px-2">
          {typeof screen === "string" ? (
            <span
              aria-hidden="true"
              data-index={NAV.findIndex((n) => n.key === screen)}
              className="nav-indicator pointer-events-none absolute inset-x-2 top-0 h-9 rounded-lg bg-accent"
            />
          ) : null}
          {NAV.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                dispatch({ kind: "spaceNotice.clear" });
                setScreen(key);
              }}
              data-testid={`nav-${key}`}
              aria-current={screen === key ? "page" : undefined}
              className={cn(
                "roll relative flex h-9 w-full items-center gap-3 rounded-lg px-3 text-start text-sm transition-colors duration-500",
                screen === key ? "text-white" : "text-foreground/60 hover:text-foreground",
              )}
            >
              <Icon className={cn("h-4 w-4 transition-transform duration-500", screen === key && "scale-110")} />
              <RollingText text={t(label)} />
            </button>
          ))}
        </nav>
        <div className="mt-6 min-h-0 flex-1 space-y-5 overflow-y-auto px-2 pb-3">
          <ConversationsNav online={s.status.connection === "online"} onOpen={() => setScreen("dialog")} />
          <SpacesNav
            online={s.status.connection === "online"}
            activeSpaceId={typeof screen === "object" ? screen.spaceId : null}
            canCreate={s.status.policy?.canCreateSpace !== false}
            version={s.spacesVersion}
            onSelect={(spaceId) => {
              dispatch({ kind: "spaceNotice.clear" });
              setScreen({ kind: "space", spaceId });
            }}
          />
          <div>
            <p className="px-3 pb-1 text-xs text-muted-foreground">{t("Активные задачи")}</p>
            {active.length === 0 ? <p className="px-3 py-1 text-sm text-muted-foreground/70">{t("Нет задач в работе")}</p> : null}
            {active.map((k) => (
              <button
                key={k.taskId}
                type="button"
                onClick={() => setScreen("dialog")}
                className="row-hover anim-rise flex w-full items-center gap-2 truncate rounded-lg px-3 py-1.5 text-start text-sm text-foreground/75 hover:text-foreground"
                title={k.title}
              >
                {k.status === "waiting_approval" ? <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-brand" /> : <SpiralMark spin className="h-3.5 w-3.5" />}
                <span className="row-title truncate">{k.title}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-3 border-t border-border px-3 py-3">
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand/20 text-sm font-medium text-brand">{(email[0] ?? "?").toUpperCase()}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm">{email}</p>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="connection" data-state={s.status.connection}>
              <span className={cn("h-1.5 w-1.5 rounded-full", conn.tone, s.status.connection === "online" && "anim-pulse")} />
              {t(conn.text)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void api()?.logout()}
            data-testid="logout"
            title={t("Выйти")}
            aria-label={t("Выйти")}
            className="group rounded-full p-2 text-muted-foreground transition-colors duration-500 hover:bg-white hover:text-black"
          >
            <LogOut className="h-4 w-4 transition-transform duration-500 group-hover:translate-x-0.5 rtl:-scale-x-100 rtl:group-hover:-translate-x-0.5" />
          </button>
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        {s.status.session.ephemeral ? <Banner tone="warn">{t("Хранилище ключей недоступно: после перезапуска потребуется войти снова.")}</Banner> : null}
        {s.status.policy === null ? <Banner tone="muted">{t("Политика устройства не получена: доступ к файлам временно недоступен.")}</Banner> : null}
        {s.error ? (
          <Banner tone="error" testId="error">
            {t(s.error)}
          </Banner>
        ) : null}
        {s.spaceNotice ? (
          <Banner tone="warn" testId="space-revoked-notice">
            {t(s.spaceNotice)}
          </Banner>
        ) : null}
        <div key={typeof screen === "string" ? screen : `space:${screen.spaceId}`} className="anim-fade min-h-0 flex-1">
          {screen === "dialog" ? (
            <Dialog
              dialog={s.dialog}
              attachments={s.attachments.filter((x) => !x.spaceId && (!x.streamKey || x.streamKey === PERSONAL_STREAM_KEY))}
              online={s.status.connection === "online"}
              onRemoveAttachment={(id) => dispatch({ kind: "attachments.remove", id })}
              onSent={() => dispatch({ kind: "attachments.clear", streamKey: PERSONAL_STREAM_KEY })}
              onSetupNotifications={() => setScreen("settings")}
            />
          ) : null}
          {screen === "files" ? <SpaceFilesPage online={s.status.connection === "online"} /> : null}
          {screen === "folders" ? <Folders roots={s.roots} filesEnabled={s.filesEnabled} allowRoots={s.status.policy?.allowRoots === true} /> : null}
          {screen === "log" ? <OpsLog /> : null}
          {screen === "settings" ? <Settings /> : null}
          {typeof screen === "object" ? (
            <SpaceWorkspace
              spaceId={screen.spaceId}
              online={s.status.connection === "online"}
              dialogs={s.dialogs}
              attachments={s.attachments}
              version={s.spacesVersion}
              onThreadLoaded={handleThreadLoaded}
              onRemoveAttachment={handleRemoveAttachment}
              onSent={handleThreadSent}
            />
          ) : null}
        </div>
      </section>
    </div>
  );
}

function Banner({ tone, testId, children }: { tone: "warn" | "muted" | "error"; testId?: string; children: ReactNode }) {
  return (
    <div
      data-testid={testId}
      className={cn(
        "flex items-center gap-2 border-b px-4 py-2 text-xs",
        tone === "warn" && "border-amber-500/20 bg-amber-500/10 text-amber-200",
        tone === "muted" && "border-border bg-muted/50 text-muted-foreground",
        tone === "error" && "border-red-500/20 bg-red-500/10 text-red-200",
      )}
    >
      <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
      {children}
    </div>
  );
}

/**
 * Надпись «megabrain» крупными буквами, сквозь которые видна волна. Слой с надписью — чёрный фон и
 * белые буквы в режиме multiply над видео: чёрное остаётся чёрным, в буквах проступает видео.
 */
function VideoWordmark({ compact = false }: { compact?: boolean }) {
  const Tag = compact ? "span" : "h1";
  const busy = useRef(false);
  // Пересборка по клику: анимации букв проигрываются назад (буквы разлетаются), затем снова вперёд, быстрее первого раза.
  const reassemble = async (e: React.MouseEvent<HTMLElement>) => {
    if (busy.current) return;
    const anims = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(".fly-letter")).flatMap((el) => el.getAnimations());
    if (anims.length === 0) return;
    busy.current = true;
    try {
      // Пересборка на 40% быстрее первого появления.
      const speed = 1.4;
      for (const a of anims) {
        a.playbackRate = -speed;
        a.play();
      }
      await Promise.all(anims.map((a) => a.finished));
      for (const a of anims) {
        a.playbackRate = speed;
        a.play();
      }
      await Promise.all(anims.map((a) => a.finished));
    } catch {
      // анимацию отменили (экран сменился) — ничего не делаем
    } finally {
      busy.current = false;
    }
  };
  return (
    <Tag
      className={cn("relative isolate shrink-0 overflow-hidden select-none", compact ? "inline-block" : "w-fit cursor-pointer")}
      aria-label="megabrain"
      onClick={compact ? undefined : (e) => void reassemble(e)}
      data-testid={compact ? undefined : "wordmark"}
    >
      {/* Постоянная подложка: буквы видны и там, где кадр волны тёмный. */}
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-0",
          compact ? "bg-[linear-gradient(90deg,#2a1d6e_0%,#34207a_50%,#241a66_100%)]" : "bg-[linear-gradient(90deg,#1c1450_0%,#24145a_50%,#171246_100%)]",
        )}
      />
      <video
        className={cn("absolute inset-0 h-full w-full object-cover mix-blend-screen", compact ? "brightness-[1.4] contrast-[1.1]" : "scale-110 brightness-[1.2] contrast-[1.1]")}
        src="/media/login-wave.mp4"
        autoPlay
        muted
        loop
        playsInline
        aria-hidden="true"
      />
      <span
        aria-hidden="true"
        className={cn(
          "relative block font-black text-white mix-blend-multiply",
          compact
            ? "bg-black px-0.5 pb-[0.12em] text-[1.6rem] leading-[1.05] tracking-[-0.04em]"
            : "bg-black px-[0.06em] pt-[0.05em] pb-[0.22em] text-center whitespace-nowrap text-[clamp(3.5rem,12.5vw,9.5rem)] leading-[1] tracking-[-0.045em]",
        )}
      >
        {compact
          ? "megabrain"
          : Array.from("megabrain").map((ch, i) => (
              <span key={i} className="fly-letter">
                {ch}
              </span>
            ))}
      </span>
    </Tag>
  );
}

function Login({ status, leaving = false }: { status: AppStatus; leaving?: boolean }) {
  const t = useT();
  const [busy, setBusy] = useState(status.session.state === "signing_in");
  const reason = status.session.reason;
  // Вход выполнен: буквы улетают по своим траекториям в обратную сторону (быстрее, чем прилетали).
  useEffect(() => {
    if (!leaving) return;
    for (const el of document.querySelectorAll<HTMLElement>(".fly-letter"))
      for (const a of el.getAnimations()) {
        a.playbackRate = -1.6;
        a.play();
      }
  }, [leaving]);
  return (
    <main className="flex h-full items-center justify-center bg-background p-6 text-foreground" data-testid="login" data-leaving={String(leaving)}>
      <div className="flex w-full max-w-sm flex-col items-center text-center">
        <div className="flex w-max items-center justify-center gap-[1.5vw]">
          <SpringLogo className="h-[clamp(3.25rem,10vw,7.5rem)] w-[clamp(3.25rem,10vw,7.5rem)] shrink-0" />
          <VideoWordmark />
        </div>
        <div className="login-rest flex w-full flex-col items-center">
          <p className="anim-rise mt-3 text-sm text-muted-foreground [--delay:1350ms]">{t("Ваш рабочий помощник. Вход — через учётную запись организации.")}</p>
          {reason ? (
            <p className="mt-6 w-full rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-red-200" data-testid="login-reason">
              {t(reason.message)}
            </p>
          ) : null}
          <Button
            className="anim-rise mt-10 h-12 w-full text-[15px] [--delay:1450ms] [--fill:#4a2fb8] [--fill-fg:#fff]"
            disabled={busy}
            data-testid="login-button"
            onClick={() => {
              setBusy(true);
              void api()
                ?.login()
                .finally(() => setBusy(false));
            }}
          >
            {busy ? (
              <>
                <SpiralMark spin tone="current" className="h-4 w-4" /> {t("Ожидание входа в браузере…")}
              </>
            ) : (
              t("Войти")
            )}
          </Button>
          <p className="anim-fade mt-4 text-xs text-muted-foreground/80 [--delay:1600ms]">{t("Откроется браузер со страницей входа вашей организации.")}</p>
        </div>
      </div>
    </main>
  );
}

const SUGGESTIONS = ["Что у меня запланировано на сегодня?", "Найди в моих папках договор с «Ромашкой»", "Следи за страницей поставщика и сообщи об изменениях"];

function Dialog({
  dialog,
  attachments,
  online,
  onRemoveAttachment,
  onSent,
  onSetupNotifications,
}: {
  dialog: DialogState;
  attachments: readonly AttachmentEvent[];
  online: boolean;
  onRemoveAttachment: (id: string) => void;
  onSent: () => void;
  onSetupNotifications: () => void;
}) {
  const t = useT();
  const [text, setText] = useState("");
  const [fileMsg, setFileMsg] = useState<string | null>(null);
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const files = useSpaceFileActions(setFileMsg);
  const { dragging, dropHandlers, attachDroppedFiles } = useFileDrop({
    enabled: online,
    onError: setFileMsg,
    t,
  });
  const openAttachmentOrArtifact = (path: string) => (isTextPreviewablePath(path) ? setPreviewPath(path) : files.open(path));
  const uploading = attachments.some((a) => a.state === "uploading");
  const ready = attachments.flatMap((a) => (a.state === "ready" && a.path ? [a.path] : []));
  const end = useRef<HTMLDivElement>(null);
  const { ref: scroller, lenis } = useSmoothScroll<HTMLDivElement>();
  const openLink = (url: string) => void api()?.openLink(url);
  useEffect(() => {
    // В новых Chromium scrollIntoView возвращает Promise; эффект не должен возвращать его React.
    if (lenis.current && end.current) lenis.current.scrollTo(end.current, { offset: 0, duration: 0.9 });
    else void end.current?.scrollIntoView?.({ block: "end" });
  }, [dialog.items.length]);

  const send = (q: string) => {
    const v = q.trim() || (ready.length > 0 ? t("Посмотри приложенные файлы.") : "");
    if (!v || uploading) return;
    setText("");
    void api()?.sendMessage(v, ready.length > 0 ? ready : undefined);
    if (attachments.length > 0) onSent();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send(text);
  };
  const empty = dialog.items.length === 0;

  return (
    <div className="flex h-full min-h-0">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col" data-testid="dialog-main" {...dropHandlers}>
        {dragging && online ? (
          <div
            data-testid="dialog-drop-overlay"
            className="pointer-events-none absolute inset-3 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-white/60 bg-background/80 backdrop-blur-[1px]"
          >
            <div className="flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 text-sm font-medium text-foreground shadow-lg">
              <Paperclip className="h-4 w-4" />
              <span>{t("Перетащите файлы сюда, чтобы приложить")}</span>
            </div>
          </div>
        ) : null}
        <div ref={scroller} className="flex-1 overflow-y-auto" data-testid="feed">
        <div className="flex min-h-full flex-col">
          {empty ? (
            // my-auto центрирует блок по высоте, а py-8 держит его на расстоянии от плашек сверху, если места мало.
            <div className="mx-auto my-auto flex w-full max-w-2xl flex-col items-center px-6 py-8 text-center">
              {/* Пружина раскрывается при появлении и дальше медленно вращается; видео — как в надписи. */}
              <span className="spin-slow mb-4 inline-block">
                <SpringLogo className="h-16 w-16" />
              </span>
              <MaskedHeading text={t("Чем помочь?")} className="text-4xl font-semibold tracking-tight" />
              <p className="anim-rise mt-3 text-sm text-muted-foreground [--delay:200ms]">
                {t("Поручите задачу — помощник выполнит её и сообщит о результате, даже если приложение закрыто.")}
              </p>
              <NotificationPrompt onSetup={onSetupNotifications} />
              <div className="stagger mt-6 w-full border-t border-border">
                {SUGGESTIONS.map((key) => t(key)).map((q) => (
                  <button
                    key={q}
                    type="button"
                    onClick={() => send(q)}
                    className="row-hover anim-rise flex w-full items-center gap-4 border-b border-border px-2 py-3 last:border-b-0 text-start text-[15px] text-foreground/80 transition-colors duration-500 hover:text-white"
                  >
                    <span className="row-thumb grid h-8 w-8 shrink-0 place-items-center rounded-full border border-input">
                      <MessageSquare className="h-3.5 w-3.5" />
                    </span>
                    <span className="row-title flex-1">{q}</span>
                    <ArrowUpRight className="row-arrow h-4 w-4 rtl:-scale-x-100" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto w-full max-w-3xl space-y-5 px-6 py-6" data-testid="dialog-column">
              {dialog.items.map((it) => {
                switch (it.kind) {
                  case "user":
                    return (
                      <div key={`u-${it.id}`} className="anim-rise flex justify-end">
                        <div className="max-w-[80%] rounded-3xl bg-secondary px-5 py-2.5 text-[15px] leading-relaxed" data-testid="msg-user" data-status={it.status}>
                          <p className="whitespace-pre-wrap">{it.text}</p>
                          {it.attachments?.length ? <SentAttachments paths={it.attachments} onOpen={openAttachmentOrArtifact} /> : null}
                          {it.status === "sending" ? <p className="mt-1 text-xs text-muted-foreground">{t("Отправка…")}</p> : null}
                          {it.status === "failed" ? (
                            <p className="mt-1 flex items-center gap-1 text-xs text-red-300">
                              {t("Не отправлено.")}
                              <button type="button" className="inline-flex items-center gap-1 underline" data-testid="retry" onClick={() => void api()?.retryMessage(it.id)}>
                                <RotateCw className="h-3 w-3" /> {t("Повторить")}
                              </button>
                            </p>
                          ) : null}
                        </div>
                      </div>
                    );
                  case "assistant":
                    return (
                      <div key={`a-${it.id}`} className="anim-rise flex gap-3" data-testid="msg-assistant" data-final={String(it.final)}>
                        <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center">
                          <SpiralMark spin={!it.final} className="h-6 w-6" />
                        </span>
                        <div className="min-w-0 flex-1 text-[15px] leading-relaxed">
                          <Markdown text={it.text} openLink={openLink} />
                        </div>
                      </div>
                    );
                  case "tool":
                    if (it.artifact && it.outcome === "ok") {
                      const path = it.artifact.path;
                      return <ArtifactCard key={`t-${it.id}`} title={it.artifact.title} path={path} onOpen={() => openAttachmentOrArtifact(path)} onSave={() => files.save(path)} />;
                    }
                    return (
                      <div
                        key={`t-${it.id}`}
                        className="anim-fade ms-10 flex items-center gap-2 text-xs text-muted-foreground"
                        data-testid="tool"
                        data-outcome={it.outcome ?? "running"}
                      >
                        {it.outcome === undefined ? (
                          <SpiralMark spin className="h-3.5 w-3.5" />
                        ) : it.outcome === "ok" ? (
                          <CircleCheck className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <CircleX className="h-3.5 w-3.5 text-red-400" />
                        )}
                        <span className="font-mono">{it.summary ?? it.tool}</span>
                        {it.outcome && it.outcome !== "ok" ? ` — ${t({ failed: "ошибка", denied: "запрещено", rejected: "отклонено", cancelled: "отменено" }[it.outcome])}` : ""}
                      </div>
                    );
                  case "task": {
                    const k = dialog.tasks[it.id];
                    if (!k) return null;
                    const done = FINAL.has(k.status);
                    return (
                      <div
                        key={`k-${it.id}`}
                        className="anim-rise row-hover ms-10 flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-sm"
                        data-testid="task"
                        data-status={k.status}
                      >
                        <span className="row-thumb grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent">
                          {done ? <ListChecks className="h-4 w-4 text-muted-foreground" /> : <SpiralMark spin className="h-4 w-4" />}
                        </span>
                        <div className="min-w-0">
                          <p className="row-title truncate font-medium">{k.title}</p>
                          <p className="text-xs text-muted-foreground">{k.status in TASK_STATUS ? t(TASK_STATUS[k.status] as string) : k.status}</p>
                        </div>
                        {!done ? (
                          <Button variant="outline" className="ms-auto" data-testid="task-cancel" onClick={() => void api()?.cancelTask(k.taskId)}>
                            <Square className="h-3 w-3" /> {t("Остановить")}
                          </Button>
                        ) : null}
                      </div>
                    );
                  }
                  case "notification":
                    return (
                      <div key={`n-${it.id}`} className="anim-rise ms-10 flex gap-3 rounded-2xl border border-input bg-card px-4 py-3 text-sm" data-testid="notification">
                        <Bell className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
                        <div>
                          <p className="font-medium">{it.title}</p>
                          <p className="text-foreground/85">{it.body}</p>
                        </div>
                      </div>
                    );
                  case "approval": {
                    const a = dialog.approvals[it.id];
                    if (!a) return null;
                    return (
                      <div
                        key={`p-${it.id}`}
                        className={cn(
                          "anim-rise ms-10 flex items-center gap-3 rounded-2xl border px-4 py-3 text-sm",
                          a.outcome === undefined ? "border-white/40 bg-white/[0.06]" : "border-border bg-card",
                        )}
                        data-testid="approval-item"
                        data-outcome={a.outcome ?? "pending"}
                      >
                        <ShieldCheck className={cn("h-4 w-4 shrink-0", a.outcome === undefined ? "text-brand" : "text-muted-foreground")} />
                        <span>
                          {t("Нужно согласование:")} <span className="font-mono">{a.tool}</span>
                        </span>
                        {a.outcome === undefined ? (
                          <Button className="ms-auto" onClick={() => void api()?.openApproval(a.requestId)}>
                            {t("Рассмотреть")}
                          </Button>
                        ) : (
                          <span className="ms-auto text-muted-foreground">
                            {t({ approved: "разрешено", rejected: "отклонено", withdrawn: "снято", expired: "истекло" }[a.outcome])}
                          </span>
                        )}
                      </div>
                    );
                  }
                }
              })}
              <div ref={end} />
            </div>
          )}
        </div>
      </div>
      <form
        onSubmit={submit}
        className="mx-auto w-full max-w-3xl px-6 pb-5"
        data-testid="composer"
      >
        {fileMsg ? (
          <p className="mb-2 text-xs text-red-300" data-testid="file-msg">
            {fileMsg}
          </p>
        ) : null}
        {attachments.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-2" data-testid="attachments">
            {attachments.map((a) => (
              <AttachmentChip key={a.id} a={a} onRemove={() => onRemoveAttachment(a.id)} />
            ))}
          </div>
        ) : null}
        <div
          className={cn(
            "flex items-end gap-3 rounded-3xl border border-input bg-card px-5 pt-4 pb-3 transition-[border-color,box-shadow] duration-500 focus-within:border-white/60 focus-within:shadow-[0_0_0_4px_rgb(255_255_255/0.04)]",
            dragging && "border-white/70 shadow-[0_0_0_4px_rgb(255_255_255/0.08)]",
          )}
        >
          <button
            type="button"
            onClick={() => {
              setFileMsg(null);
              void api()
                ?.attachFiles()
                ?.catch(() => setFileMsg(t("Не удалось выбрать файл.")));
            }}
            disabled={!online || attachments.length >= 10}
            data-testid="attach"
            title={t("Приложить файлы")}
            aria-label={t("Приложить файлы")}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-500 hover:bg-white hover:text-black disabled:opacity-30"
          >
            <Paperclip className="h-4 w-4" />
          </button>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              if (!online) return;
              const list = extractTransferFiles(e.clipboardData);
              if (list.length === 0) return;
              e.preventDefault();
              void attachDroppedFiles(list);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) submit(e);
            }}
            rows={4}
            placeholder={dragging ? t("Отпустите, чтобы приложить файлы") : t("Напишите помощнику…")}
            className="max-h-72 min-h-28 flex-1 resize-none self-stretch bg-transparent align-top text-[15px] leading-7 outline-none placeholder:text-muted-foreground"
            data-testid="input"
          />
          <button
            type="submit"
            data-testid="send"
            aria-label={t("Отправить")}
            disabled={uploading || (text.trim() === "" && ready.length === 0)}
            className="group grid h-9 w-9 shrink-0 place-items-center rounded-full bg-white text-black transition-[transform,opacity] duration-500 [transition-timing-function:var(--ease-out)] hover:scale-110 active:scale-95 disabled:scale-90 disabled:opacity-25"
          >
            <ArrowUp className="h-4 w-4 transition-transform duration-500 group-hover:-translate-y-0.5" />
          </button>
        </div>
        <p className="mt-2 text-center text-xs text-muted-foreground/70">{t("Enter — отправить, Shift+Enter — новая строка. Файлы можно перетащить сюда.")}</p>
      </form>
      </div>
      {previewPath ? (
        <FilePreviewPane
          path={previewPath}
          canEdit={online}
          onClose={() => setPreviewPath(null)}
          onOpenExternal={() => files.open(previewPath)}
          onSave={() => files.save(previewPath)}
        />
      ) : null}
    </div>
  );
}

const DENY_TEXT: Record<string, string> = {
  keys: "ключи SSH и GPG",
  credentials: "учётные данные",
  password_store: "хранилище паролей",
  browser_profile: "профиль браузера",
  system: "системный каталог",
};

function Toggle({ checked, onChange, testId }: { checked: boolean; onChange: (v: boolean) => void; testId: string }) {
  return (
    <label className="relative inline-flex cursor-pointer items-center">
      <input type="checkbox" className="peer sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      <span className="h-5 w-9 rounded-full bg-secondary transition-colors duration-500 peer-checked:bg-white" />
      <span className="absolute start-0.5 h-4 w-4 rounded-full bg-foreground transition-[transform,background-color] duration-500 [transition-timing-function:var(--ease-snap)] peer-checked:translate-x-4 peer-checked:bg-black rtl:peer-checked:-translate-x-4" />
    </label>
  );
}

function Folders({ roots, filesEnabled, allowRoots }: { roots: readonly RootView[]; filesEnabled: boolean; allowRoots: boolean }) {
  const t = useT();
  const [msg, setMsg] = useState<string | null>(null);
  const pick = async () => {
    const r = await api()?.pickFolder();
    if (!r) return;
    setMsg(
      r.kind === "denied"
        ? t("Эту папку открыть нельзя: {reason}.", { reason: t(DENY_TEXT[r.category] ?? "закрытое расположение") })
        : r.kind === "policy"
          ? t("Открытие папок запрещено политикой устройства.")
          : r.kind === "duplicate"
            ? t("Эта папка уже открыта.")
            : r.kind === "added" && r.warnHome
              ? t("Открыта домашняя папка целиком.")
              : null,
    );
  };
  return (
    <Page testId="folders" title={t("Папки на компьютере")} lead={t("Помощник видит только открытые здесь папки и только пока приложение запущено.")}>
      {!allowRoots ? (
        <p className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
          {t("Политика устройства не разрешает открывать папки. Обратитесь к администратору.")}
        </p>
      ) : null}
      <div className="flex items-center gap-4 rounded-2xl border border-border bg-card px-5 py-4">
        <div className="flex-1">
          <p className="text-sm font-medium">{t("Доступ к файлам")}</p>
          <p className="text-xs text-muted-foreground">{t("Выключите, чтобы временно закрыть помощнику все папки.")}</p>
        </div>
        <Toggle checked={filesEnabled} onChange={(v) => void api()?.setFilesEnabled(v)} testId="files-enabled" />
      </div>
      <ul className="overflow-hidden rounded-2xl border border-border bg-card">
        {roots.length === 0 ? <li className="px-5 py-6 text-center text-sm text-muted-foreground">{t("Открытых папок нет.")}</li> : null}
        {roots.map((r) => (
          <li key={r.id} className="row-hover flex items-center gap-4 border-b border-border px-5 py-3 last:border-b-0" data-testid="root" data-available={String(r.available)}>
            <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
              <FolderOpen className="h-4 w-4 text-muted-foreground" />
            </span>
            <div className="row-title min-w-0 flex-1">
              <p className="text-sm font-medium">
                {r.name}
                {!r.available ? <span className="ms-2 text-xs font-normal text-red-300">{t("недоступна")}</span> : null}
              </p>
              <p dir="ltr" className="truncate font-mono text-xs text-muted-foreground" title={r.path}>
                {r.path}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void api()?.closeFolder(r.id)}
              data-testid="root-close"
              title={t("Закрыть папку")}
              aria-label={t("Закрыть папку")}
              className="rounded-full p-2 text-muted-foreground transition-[background-color,color,transform] duration-500 hover:rotate-90 hover:bg-white hover:text-black"
            >
              <X className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      <Button disabled={!allowRoots} onClick={() => void pick()} data-testid="root-add">
        <Plus className="h-4 w-4" /> {t("Открыть папку…")}
      </Button>
      {msg ? (
        <p className="text-sm text-foreground/85" data-testid="folders-msg">
          {msg}
        </p>
      ) : null}
    </Page>
  );
}

function OpsLog() {
  const { t, locale } = useI18n();
  const [items, setItems] = useState<OpEntry[]>([]);
  useEffect(() => {
    void api()?.listOperations().then(setItems);
  }, []);
  return (
    <Page testId="opslog" title={t("Журнал локальных операций")} lead={t("Что помощник делал с файлами на этом компьютере. Журнал хранится только здесь.")}>
      {items.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-border bg-card px-5 py-10 text-center">
          <FileText className="mb-3 h-6 w-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{t("Операций пока не было.")}</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-border bg-card">
          <table className="w-full text-start text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">{t("Время")}</th>
                <th className="px-4 py-2 font-medium">{t("Инструмент")}</th>
                <th className="px-4 py-2 font-medium">{t("Путь")}</th>
                <th className="px-4 py-2 font-medium">{t("Итог")}</th>
                <th className="px-4 py-2 text-end font-medium">{t("Длительность")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((e) => (
                <tr key={`${e.callId}-${e.at}`} className="border-t border-border" data-testid="op">
                  <td className="px-4 py-2 whitespace-nowrap text-muted-foreground">{new Date(e.at).toLocaleString(locale)}</td>
                  <td className="px-4 py-2 font-mono">{e.tool}</td>
                  <td dir="ltr" className="px-4 py-2 font-mono break-all">
                    {e.path ?? ""}
                  </td>
                  <td className={cn("px-4 py-2", e.outcome === "ok" ? "text-emerald-300" : "text-red-300")}>
                    {e.outcome === "ok" ? t("выполнено") : t("отказ: {code}", { code: e.code ?? "" })}
                  </td>
                  <td className="px-4 py-2 text-end text-muted-foreground">{t("{ms} мс", { ms: e.durationMs })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Page>
  );
}
