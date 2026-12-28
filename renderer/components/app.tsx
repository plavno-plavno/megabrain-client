"use client";

import "@/lib/zod-csp";
import { EmojiPicker, MascotText } from "./ui/mascot-emoji";
import { LockControl } from "./workspace-lock";
import { Noli } from "@/components/ui/noli";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type FormEvent, type ReactNode } from "react";
import { contextIndexKey, type CitationRef, type IndexStatus, type PreviewAnchor } from "../../src/shared/context";
import { applyDialogEvent, emptyDialog, type DialogState } from "../../src/shared/dialog";
import type { SearchFileSection } from "../../src/shared/search";
import { PERSONAL_STREAM_KEY, type SpaceSummary } from "../../src/shared/spaces";
import type { AppStatus, AttachmentEvent, RootView } from "../../src/shared/ui";
import { ContextBar } from "@/components/context-bar";
import { ConversationsNav } from "@/components/conversations";
import {
  HistoricalContextView,
  useMessageFocus,
  type FileNavigationTarget,
  type HistoricalContextState,
  type MessageFocusTarget,
} from "@/components/historical-context";
import { FilePreviewPane, isTextPreviewablePath } from "@/components/markdown-preview";
import { PagePreviewOcclusionProvider } from "@/components/page-preview-occlusion";
import { usePageBuildPreview } from "@/components/page-build-pane";
import { PageProgressCard } from "@/components/page-progress-card";
import { QuotaExceededCard, QuotaLockBanner } from "@/components/quota-exceeded-banner";
import { QuotaIndicator } from "@/components/quota-indicator";
import { ArtifactCard, AttachmentChip, extractTransferFiles, SentAttachments, SpaceFilesPage, useFileDrop, useSpaceFileActions } from "@/components/space-files";
import { UserSettings } from "@/components/user-settings";
import { SpacesNav } from "@/components/spaces-nav";
import { SpaceWorkspace } from "@/components/space-workspace";
import { WorkspaceSearchPalette } from "@/components/workspace-search";
import { Button } from "@/components/ui/button";
import { api, type ArtifactDocMeta, type ArtifactPageMeta, type OpEntry, type QuotaExceededDetail, type SearchHit, type UiEvent, type UiSnapshot, type UserQuotaSnapshot } from "@/lib/api";
import { CitationList, DbCitationNotice, Markdown } from "@/lib/markdown";
import { useI18n, useT } from "@/lib/i18n";
import { MaskedHeading } from "@/components/ui/rolling-text";
import { SpiralMark, SpringLogo } from "@/components/ui/spring-logo";
import { useSmoothScroll } from "@/lib/smooth-scroll";
import { RecurringTasks } from "./recurring-tasks";
import { Page } from "@/components/page";
import { NotificationPrompt, Settings } from "@/components/notifications";
import { groupDialogItems, ToolActivityLine } from "@/components/tool-activity";
import { OrchestratorAvatar, UserAvatar } from "@/components/user-avatar";
import { cn, inferSearchFileSection, isDocxPath, isImagePath, isPdfPath, isTabularPath } from "@/lib/utils";
import { useAppearanceFlag, useLightTheme } from "@/lib/appearance";
import {
  ArrowUp,
  Bell,
  FileText,
  FolderOpen,
  HardDrive,
  ListChecks,
  LogOut,
  Paperclip,
  MessageSquare,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  Users,
  Plus,
  RotateCw,
  ScrollText,
  Search,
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
  /** Pending attachments in the input box, not yet sent. */
  attachments: readonly AttachmentEvent[];
  spacesVersion: number;
  spaceNotice: string | null;
  unreadBySpace: Readonly<Record<string, { unreadCount: number; unreadMentions: number }>>;
  indexStatusByKey: Readonly<Record<string, IndexStatus>>;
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
      return { ...s, dialog: emptyDialog(), dialogs: { [PERSONAL_STREAM_KEY]: emptyDialog() }, indexStatusByKey: {} };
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
    case "unread.snapshot": {
      const unreadBySpace: Record<string, { unreadCount: number; unreadMentions: number }> = {};
      for (const sp of a.spaces) {
        unreadBySpace[sp.spaceId] = { unreadCount: sp.unreadCount, unreadMentions: sp.unreadMentions };
      }
      return { ...s, unreadBySpace };
    }
    case "context.indexing": {
      const key = contextIndexKey(a.path, a.spaceId);
      return { ...s, indexStatusByKey: { ...s.indexStatusByKey, [key]: a.status } };
    }
    case "thread.activity":
    case "thread.read_watermark":
    case "navigate":
    case "pagePreview.state":
    case "pagePreview.escape":
    case "shortcut.search":
      return s;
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
      if (a.code === "quota_exceeded" && a.quota) return s;
      return { ...s, error: a.message };
    case "language":
      return s;
    case "attachment": {
      // An event for an attachment already removed by the user does not restore it.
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

type PersonalScreen = "tasks" | "dialog" | "files" | "folders" | "log" | "settings";
type Screen = PersonalScreen | { kind: "space"; spaceId: string };

type NavTarget =
  | { readonly nonce: number; readonly kind: "personal-chat"; readonly conversationId?: string; readonly focusMessageId?: string; readonly seq?: number }
  | { readonly nonce: number; readonly kind: "space"; readonly spaceId: string }
  | { readonly nonce: number; readonly kind: "space-thread"; readonly spaceId: string; readonly threadId: string; readonly focusMessageId?: string; readonly seq?: number }
  | { readonly nonce: number; readonly kind: "personal-file"; readonly path: string; readonly section: SearchFileSection; readonly reportPath?: string; readonly searchQuery?: string }
  | { readonly nonce: number; readonly kind: "space-file"; readonly spaceId: string; readonly path: string; readonly section: SearchFileSection; readonly reportPath?: string; readonly searchQuery?: string };

const NAV: readonly { key: PersonalScreen; label: string; icon: typeof MessageSquare }[] = [
  { key: "dialog", label: "Диалог", icon: MessageSquare },
  { key: "tasks", label: "Поручения", icon: ListChecks },
  { key: "files", label: "Файлы", icon: HardDrive },
  { key: "folders", label: "Папки", icon: FolderOpen },
  { key: "log", label: "Журнал", icon: ScrollText },
  { key: "settings", label: "Уведомления", icon: Bell },
];

function ThemeButton({ light, toggle, compact }: { light: boolean; toggle: () => void; compact: boolean }) {
  const t = useT();
  const label = light ? t("Тёмная тема") : t("Светлая тема");
  const Icon = light ? Moon : Sun;
  return (
    <button
      type="button"
      data-testid="theme-toggle"
      title={label}
      aria-label={label}
      onClick={toggle}
      className={cn(
        "flex h-10 shrink-0 items-center gap-3 rounded-lg text-sm text-muted-foreground light:font-medium light:text-foreground light:hover:bg-[var(--sidebar-hover)] transition-colors hover:bg-accent hover:text-foreground",
        compact ? "w-10 justify-center" : "w-full px-3",
      )}
    >
      <Icon className="size-5" />
      {!compact && label}
    </button>
  );
}

export function App() {
  const [light, setLight] = useLightTheme();
  const [compact, setCompact] = useAppearanceFlag("megabrain.compactSidebar");
  const [spaces, setSpaces] = useState<SpaceSummary[]>([]);
  const spacesSection = useRef<HTMLDivElement>(null);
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
    unreadBySpace: {},
    indexStatusByKey: {},
  });
  const t = useT();
  const [screen, setScreen] = useState<Screen>("dialog");
  const [navTarget, setNavTarget] = useState<NavTarget | null>(null);
  const [activeThread, setActiveThread] = useState<{ spaceId: string; threadId: string | null } | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchSessionKey, setSearchSessionKey] = useState(0);
  const [personalFocus, setPersonalFocus] = useState<MessageFocusTarget | null>(null);
  const [personalHistory, setPersonalHistory] = useState<{ state: HistoricalContextState; nonce: number } | null>(null);
  const [personalNavNotice, setPersonalNavNotice] = useState<string | null>(null);
  const [personalReviseDoc, setPersonalReviseDoc] = useState<{ readonly path: string; readonly nonce: number } | null>(null);
  const [quotaSnapshot, setQuotaSnapshot] = useState<UserQuotaSnapshot | null>(null);
  const [quotaBlockedBy, setQuotaBlockedBy] = useState<QuotaExceededDetail | null>(null);
  const [quotaLoading, setQuotaLoading] = useState(false);
  const [quotaRetryTick, setQuotaRetryTick] = useState(0);
  const quotaReqSeqRef = useRef(0);
  const navNonceRef = useRef(0);
  const personalNavSeqRef = useRef(0);
  const dialogRef = useRef(s.dialog);
  dialogRef.current = s.dialog;
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const refreshQuotas = useCallback(async () => {
    const a = api();
    if (!a?.getQuotas) return;
    const seq = ++quotaReqSeqRef.current;
    setQuotaLoading(true);
    try {
      const snap = await a.getQuotas();
      if (seq !== quotaReqSeqRef.current) return;
      setQuotaSnapshot(snap);
      if (snap !== null) {
        setQuotaBlockedBy(snap.blocked ? snap.blockedBy : null);
        if (snap.blocked) setQuotaRetryTick((n) => n + 1);
      }
    } catch {
      // Never block conversation on quota endpoint errors.
    } finally {
      if (seq === quotaReqSeqRef.current) setQuotaLoading(false);
    }
  }, []);
  const refreshQuotasRef = useRef(refreshQuotas);
  refreshQuotasRef.current = refreshQuotas;
  const handleThreadLoaded = useCallback((streamKey: string, dialog: DialogState) => {
    dispatch({ kind: "thread.dialog", streamKey, dialog });
  }, []);
  const handleRemoveAttachment = useCallback((id: string) => dispatch({ kind: "attachments.remove", id }), []);
  const handleThreadSent = useCallback((streamKey: string) => dispatch({ kind: "attachments.clear", streamKey }), []);
  const handleActiveThreadChange = useCallback((spaceId: string, threadId: string | null) => {
    setActiveThread({ spaceId, threadId });
  }, []);
  // Post-login transition: login screen scatters (leaving), then the UI fades in (entered).
  const [leaving, setLeaving] = useState(false);
  const [entered, setEntered] = useState(false);
  const wasSignedOut = useRef<boolean | null>(null);
  const ready = s.status !== null;
  const signedIn = s.status?.session.state === "signed_in";
  const signedInRef = useRef(signedIn);
  signedInRef.current = signedIn;
  useEffect(() => {
    if (!ready) return;
    if (!signedIn) {
      wasSignedOut.current = true;
      setEntered(false);
      setSearchOpen(false);
      setSearchSessionKey((k) => k + 1);
      setPersonalFocus(null);
      setPersonalHistory(null);
      setPersonalNavNotice(null);
      quotaReqSeqRef.current += 1;
      setQuotaSnapshot(null);
      setQuotaBlockedBy(null);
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
      if (e.kind === "navigate") {
        dispatch({ kind: "spaceNotice.clear" });
        const nonce = ++navNonceRef.current;
        setScreen({ kind: "space", spaceId: e.spaceId });
        setNavTarget(
          e.threadId
            ? {
                nonce,
                kind: "space-thread",
                spaceId: e.spaceId,
                threadId: e.threadId,
                ...(e.focusMessageId ? { focusMessageId: e.focusMessageId } : {}),
              }
            : { nonce, kind: "space", spaceId: e.spaceId },
        );
      }
      if (e.kind === "shortcut.search" && signedInRef.current) {
        setSearchOpen(true);
      }
      if (e.kind === "dialog") {
        if (e.event.type === "quota.exceeded") {
          setQuotaBlockedBy(e.event.quota);
          void refreshQuotasRef.current();
        } else if (e.event.type === "assistant.message") {
          void refreshQuotasRef.current();
        }
      }
      if (e.kind === "error" && e.code === "quota_exceeded") {
        if (e.quota) setQuotaBlockedBy(e.quota);
        void refreshQuotasRef.current();
      }
      dispatch(e);
    });
    void a.getState().then((snap) => dispatch({ kind: "snapshot", s: snap }));
    return off;
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "k" && e.code !== "KeyK") return;
      e.preventDefault();
      setSearchOpen((prev) => !prev);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [signedIn]);

  const handleSearchSelect = useCallback(
    (hit: SearchHit, query: string) => {
      setSearchOpen(false);
      dispatch({ kind: "spaceNotice.clear" });
      const nonce = ++navNonceRef.current;

      if (hit.kind === "space" && hit.spaceId) {
        setNavTarget({ nonce, kind: "space", spaceId: hit.spaceId });
        setScreen({ kind: "space", spaceId: hit.spaceId });
        return;
      }

      if ((hit.kind === "thread" || hit.kind === "thread_message") && hit.spaceId && hit.threadId) {
        setNavTarget({
          nonce,
          kind: "space-thread",
          spaceId: hit.spaceId,
          threadId: hit.threadId,
          ...(hit.messageId ? { focusMessageId: hit.messageId } : {}),
          ...(hit.seq !== undefined ? { seq: hit.seq } : {}),
        });
        setScreen({ kind: "space", spaceId: hit.spaceId });
        return;
      }

      if (hit.kind === "file" && hit.filePath) {
        const section = hit.section ?? inferSearchFileSection(hit.filePath) ?? "docs/";
        const fileTarget: Omit<FileNavigationTarget, "nonce"> = {
          path: hit.filePath,
          section,
          ...(hit.reportPath ? { reportPath: hit.reportPath } : {}),
          ...(query ? { searchQuery: query } : {}),
        };
        if (hit.scope === "space" && hit.spaceId) {
          setNavTarget({ nonce, kind: "space-file", spaceId: hit.spaceId, ...fileTarget });
          setScreen({ kind: "space", spaceId: hit.spaceId });
        } else {
          setNavTarget({ nonce, kind: "personal-file", ...fileTarget });
          setScreen("files");
        }
        return;
      }

      if (hit.kind === "conversation" || hit.kind === "personal_message") {
        const navSeq = ++personalNavSeqRef.current;
        setPersonalNavNotice(null);
        setNavTarget({
          nonce,
          kind: "personal-chat",
          ...(hit.conversationId ? { conversationId: hit.conversationId } : {}),
          ...(hit.messageId ? { focusMessageId: hit.messageId } : {}),
          ...(hit.seq !== undefined ? { seq: hit.seq } : {}),
        });
        setScreen("dialog");

        if (!hit.conversationId) {
          setPersonalHistory(null);
          setPersonalFocus(hit.messageId ? { nonce, messageId: hit.messageId, ...(hit.seq !== undefined ? { seq: hit.seq } : {}) } : null);
          return;
        }

        const convId = hit.conversationId;
        const focusId = hit.messageId;
        const focusSeq = hit.seq;
        const title = hit.conversationTitle ?? hit.title;

        // Pre-arm focus target so autoscroll-to-bottom is suppressed when the switched transcript arrives.
        if (focusId) {
          setPersonalFocus({ nonce, messageId: focusId, ...(focusSeq !== undefined ? { seq: focusSeq } : {}) });
        } else {
          setPersonalFocus(null);
        }

        const loadPersonalHistory = async (reason: "old" | "conflict") => {
          if (!focusId) {
            setPersonalNavNotice(t("Агент сейчас выполняет задачу — переключение диалога временно недоступно."));
            return;
          }
          const ctxRes = await api()?.getSearchContext?.({
            scope: "personal",
            conversationId: convId,
            messageId: focusId,
            ...(focusSeq !== undefined ? { seq: focusSeq } : {}),
            radius: 25,
          });
          if (navSeq !== personalNavSeqRef.current) return;
          if (ctxRes?.ok) {
            setPersonalHistory({ state: { context: ctxRes.value, reason, title }, nonce: ++navNonceRef.current });
          } else {
            setPersonalNavNotice(ctxRes?.error.message || t("Не удалось загрузить исторический контекст сообщения."));
          }
        };

        void (async () => {
          const res = await api()?.switchConversation?.(convId);
          if (navSeq !== personalNavSeqRef.current) return;
          if (!res) {
            setPersonalNavNotice(t("Не удалось открыть выбранный диалог."));
            return;
          }
          if (res.ok) {
            if (!focusId) {
              setPersonalHistory(null);
              return;
            }
            const inReturned = Array.isArray(res.value.messages)
              ? res.value.messages.some((m) => m.id === focusId)
              : dialogRef.current.items.some((it) => (it.kind === "user" || it.kind === "assistant") && it.id === focusId);
            if (inReturned) {
              setPersonalHistory(null);
              setPersonalFocus({ nonce, messageId: focusId, ...(focusSeq !== undefined ? { seq: focusSeq } : {}) });
            } else {
              await loadPersonalHistory("old");
            }
            return;
          }
          if (res.error.code === "conflict") {
            setPersonalFocus(null);
            await loadPersonalHistory("conflict");
            return;
          }
          setPersonalFocus(null);
          setPersonalNavNotice(res.error.message || t("Не удалось открыть выбранный диалог."));
        })();
      }
    },
    [t],
  );

  const handleNavigateCitation = useCallback(
    (c: CitationRef) => {
      if (c.anchor.kind !== "message") return;
      const targetSpaceId = c.spaceId ?? (c.scope.startsWith("shared:") ? c.scope.slice("shared:".length) : undefined);
      if (targetSpaceId && c.anchor.threadId) {
        handleSearchSelect(
          {
            id: `cit-${c.citationId}`,
            kind: "thread_message",
            scope: "space",
            spaceId: targetSpaceId,
            threadId: c.anchor.threadId,
            messageId: c.anchor.messageId,
            ...(c.anchor.seq !== undefined ? { seq: c.anchor.seq } : {}),
            title: c.title,
            snippet: c.snippet,
            titleHighlights: [],
            snippetHighlights: [],
            updatedAt: new Date().toISOString(),
            score: 1,
          },
          "",
        );
        return;
      }
      handleSearchSelect(
        {
          id: `cit-${c.citationId}`,
          kind: "personal_message",
          scope: "personal",
          ...(c.anchor.conversationId ? { conversationId: c.anchor.conversationId } : {}),
          messageId: c.anchor.messageId,
          ...(c.anchor.seq !== undefined ? { seq: c.anchor.seq } : {}),
          title: c.title,
          snippet: c.snippet,
          titleHighlights: [],
          snippetHighlights: [],
          updatedAt: new Date().toISOString(),
          score: 1,
        },
        "",
      );
    },
    [handleSearchSelect],
  );

  const isOnline = s.status?.connection === "online";
  useEffect(() => {
    if (isOnline) {
      void api()?.syncUnread?.();
      void refreshQuotas();
    }
  }, [isOnline, refreshQuotas]);

  useEffect(() => {
    if (signedIn) void refreshQuotas();
  }, [signedIn, refreshQuotas]);

  useEffect(() => {
    if (!signedIn || !quotaBlockedBy?.resetsAt) return;
    const target = Date.parse(quotaBlockedBy.resetsAt);
    if (Number.isNaN(target)) return;
    const rawDelay = target - Date.now() + 1000;
    const delay = rawDelay <= 0 ? 3_000 : Math.min(rawDelay, 2_147_000_000);
    const timer = setTimeout(() => {
      void refreshQuotas();
    }, delay);
    return () => clearTimeout(timer);
  }, [signedIn, quotaBlockedBy?.resetsAt, quotaRetryTick, refreshQuotas]);

  useEffect(() => {
    const syncActiveView = () => {
      const a = api();
      if (!a?.setActiveView) return;
      const focused = typeof document === "undefined" ? true : document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus());
      if (typeof screen === "object") {
        const tid = activeThread?.spaceId === screen.spaceId ? activeThread.threadId : null;
        void a.setActiveView({
          focused,
          screen: `space:${screen.spaceId}`,
          spaceId: screen.spaceId,
          ...(tid ? { threadId: tid } : {}),
        });
      } else {
        void a.setActiveView({ focused, screen });
      }
    };
    syncActiveView();
    window.addEventListener("focus", syncActiveView);
    window.addEventListener("blur", syncActiveView);
    document.addEventListener("visibilitychange", syncActiveView);
    return () => {
      window.removeEventListener("focus", syncActiveView);
      window.removeEventListener("blur", syncActiveView);
      document.removeEventListener("visibilitychange", syncActiveView);
    };
  }, [screen, activeThread]);

  const personalTargetFile = useMemo<FileNavigationTarget | null>(
    () =>
      navTarget?.kind === "personal-file"
        ? {
            nonce: navTarget.nonce,
            path: navTarget.path,
            section: navTarget.section,
            ...(navTarget.reportPath ? { reportPath: navTarget.reportPath } : {}),
            ...(navTarget.searchQuery ? { searchQuery: navTarget.searchQuery } : {}),
          }
        : null,
    [navTarget],
  );
  const activeSpaceId = typeof screen === "object" ? screen.spaceId : null;
  const spaceTargetThread = useMemo(
    () =>
      navTarget?.kind === "space-thread" && activeSpaceId && navTarget.spaceId === activeSpaceId
        ? {
            nonce: navTarget.nonce,
            threadId: navTarget.threadId,
            ...(navTarget.focusMessageId ? { focusMessageId: navTarget.focusMessageId } : {}),
            ...(navTarget.seq !== undefined ? { seq: navTarget.seq } : {}),
          }
        : null,
    [activeSpaceId, navTarget],
  );
  const spaceTargetFile = useMemo<FileNavigationTarget | null>(
    () =>
      navTarget?.kind === "space-file" && activeSpaceId && navTarget.spaceId === activeSpaceId
        ? {
            nonce: navTarget.nonce,
            path: navTarget.path,
            section: navTarget.section,
            ...(navTarget.reportPath ? { reportPath: navTarget.reportPath } : {}),
            ...(navTarget.searchQuery ? { searchQuery: navTarget.searchQuery } : {}),
          }
        : null,
    [activeSpaceId, navTarget],
  );

  if (!s.status) return null;
  if (!signedIn || leaving) {
    return (
      <>
        <Login status={s.status} leaving={leaving} />
        <div className="absolute end-4 top-4">
          <ThemeButton light={light} toggle={() => setLight(!light)} compact />
        </div>
      </>
    );
  }

  const selectSpace = (spaceId: string) => {
    dispatch({ kind: "spaceNotice.clear" });
    setNavTarget(null);
    setScreen({ kind: "space", spaceId });
  };
  const sidebarLabel = compact ? t("Развернуть меню") : t("Свернуть меню");
  const SidebarIcon = compact ? PanelLeftOpen : PanelLeftClose;
  const isMac = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);
  const searchShortcut = isMac ? "⌘K" : "Ctrl+K";

  const active = Object.values(s.dialog.tasks).filter((k) => !FINAL.has(k.status));
  const email = s.status.session.email ?? "";
  const conn = CONNECTION[s.status.connection];

  return (
    <PagePreviewOcclusionProvider>
    <div className={cn("flex h-full bg-background text-foreground", entered && "anim-enter")}>
      <aside
        data-testid="sidebar"
        data-compact={compact}
        className={cn("flex shrink-0 flex-col overflow-y-auto border-e border-border bg-sidebar", compact ? "w-16" : "w-64")}
      >
        <div className={cn("flex shrink-0 items-center gap-2 px-3 pb-3 pt-4", compact && "flex-col")}>
          <SpringLogo compact className="h-7 w-7" />
          {!compact && <VideoWordmark compact />}
          <button
            type="button"
            data-testid="sidebar-toggle"
            aria-controls="sidebar-details"
            aria-expanded={!compact}
            title={sidebarLabel}
            aria-label={sidebarLabel}
            onClick={() => setCompact(!compact)}
            className={cn(
              "grid shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
              compact ? "size-10" : "ms-auto size-8",
            )}
          >
            <SidebarIcon className="size-5 rtl:-scale-x-100" />
          </button>
        </div>
        <nav className="flex shrink-0 flex-col items-center gap-1 px-2">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            data-testid="nav-search"
            aria-label={t("Поиск")}
            title={compact ? t("Поиск") : undefined}
            className={cn(
              "nav-item flex items-center gap-3 rounded-lg text-start text-sm text-foreground/70 transition-colors hover:bg-accent/50 hover:text-foreground",
              compact ? "size-10 justify-center" : "h-9 w-full px-3",
            )}
          >
            <Search className={cn("shrink-0", compact ? "size-5" : "size-4")} />
            {!compact ? (
              <>
                <span>{t("Поиск")}</span>
                <kbd
                  data-testid="nav-search-shortcut"
                  className="ms-auto rounded border border-border bg-background/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground"
                >
                  {searchShortcut}
                </kbd>
              </>
            ) : null}
          </button>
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
              aria-label={t(label)}
              title={compact ? t(label) : undefined}
              className={cn(
                "nav-item flex items-center gap-3 rounded-lg text-start text-sm transition-colors",
                compact ? "size-10 justify-center" : "h-9 w-full px-3",
                screen === key ? "bg-accent text-accent-foreground" : "text-foreground/70 hover:bg-accent/50 hover:text-foreground",
              )}
            >
              <Icon className={cn("shrink-0", compact ? "size-5" : "size-4")} />
              {!compact && <span>{t(label)}</span>}
            </button>
          ))}
          {compact && (
            <button
              type="button"
              data-testid="nav-spaces"
              aria-label={t("Пространства")}
              title={t("Пространства")}
              aria-current={typeof screen === "object" ? "page" : undefined}
              onClick={() => {
                setCompact(false);
                requestAnimationFrame(() => spacesSection.current?.focus());
              }}
              className={cn(
                "nav-item relative grid size-10 place-items-center rounded-lg transition-colors",
                typeof screen === "object" ? "bg-accent text-accent-foreground" : "text-foreground/70 hover:bg-accent hover:text-foreground",
              )}
            >
              <Users className="size-5" />
              {Object.values(s.unreadBySpace).some((sp) => sp.unreadCount > 0) && (
                <span className="absolute end-1 top-1 size-2 rounded-full bg-sky-500" />
              )}
            </button>
          )}
        </nav>
        <div id="sidebar-details" hidden={compact} className="mt-6 min-h-0 flex-1 space-y-5 overflow-y-auto px-2 pb-3">
          <ConversationsNav
            visible={screen === "dialog"}
            online={s.status.connection === "online"}
            onOpen={() => {
              personalNavSeqRef.current += 1;
              setPersonalHistory(null);
              setPersonalFocus(null);
              setPersonalNavNotice(null);
              setScreen("dialog");
            }}
          />
          <div ref={spacesSection} tabIndex={-1} aria-label={t("Пространства")}>
            <SpacesNav
              online={s.status.connection === "online"}
              activeSpaceId={typeof screen === "object" ? screen.spaceId : null}
              canCreate={s.status.policy?.canCreateSpace !== false}
              version={s.spacesVersion}
              unreadBySpace={s.unreadBySpace}
              onSpacesChange={setSpaces}
              onSelect={selectSpace}
            />
          </div>
          <div>
            <p className="px-3 pb-1 text-xs text-muted-foreground light:font-semibold light:text-foreground">{t("Активные задачи")}</p>
            {active.length === 0 ? <p className="px-3 py-1 text-sm text-muted-foreground">{t("Нет задач в работе")}</p> : null}
            {active.map((k) => (
              <button
                key={k.taskId}
                type="button"
                onClick={() => setScreen("dialog")}
                className="nav-item flex h-8 w-full items-center gap-2 truncate rounded-lg px-3 text-start text-sm text-foreground/75 transition-colors hover:bg-accent/50 hover:text-foreground"
                title={k.title}
              >
                {k.status === "waiting_approval" ? <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-brand" /> : <SpiralMark spin className="h-3.5 w-3.5" />}
                <span className="truncate">{k.title}</span>
              </button>
            ))}
          </div>
        </div>
        <div className={cn("mt-auto flex shrink-0 flex-col gap-1 px-2 py-2", compact && "items-center")}>
          <QuotaIndicator snapshot={quotaSnapshot} compact={compact} loading={quotaLoading} onRefresh={() => void refreshQuotas()} />
          <UserSettings compact={compact} light={light} setLight={setLight} />
        </div>
        <div className={cn("flex shrink-0 items-center gap-3 border-t border-border px-3 py-3", compact && "flex-col")}>
          <div className="relative" title={email}>
            <UserAvatar name={email} email={email} avatarUrl={s.status.session.avatarUrl} seed={email} size="lg" />
            {compact && <span className={cn("absolute bottom-1 end-0 size-2.5 rounded-full ring-2 ring-sidebar", conn.tone)} title={t(conn.text)} />}
          </div>
          <div className={compact ? "sr-only" : "min-w-0 flex-1"}>
            <p className="truncate text-sm">{email}</p>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="connection" data-state={s.status.connection}>
              <span className={cn("h-1.5 w-1.5 rounded-full", conn.tone, s.status.connection === "online" && "anim-pulse")} />
              {t(conn.text)}
            </p>
          </div>
          <LockControl />
          <button
            type="button"
            onClick={() => void api()?.logout()}
            data-testid="logout"
            title={t("Выйти")}
            aria-label={t("Выйти")}
            className="group rounded-full p-2 text-muted-foreground transition-colors duration-500 hover:bg-primary hover:text-primary-foreground"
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
              spaces={spaces}
              selfUserId={s.status.session.userId}
              focusTarget={personalFocus}
              historical={personalHistory}
              navNotice={personalNavNotice}
              reviseDoc={personalReviseDoc}
              onExitHistorical={() => {
                setPersonalHistory(null);
                setPersonalFocus(null);
              }}
              onDismissNotice={() => setPersonalNavNotice(null)}
              onRemoveAttachment={(id) => dispatch({ kind: "attachments.remove", id })}
              onSent={() => dispatch({ kind: "attachments.clear", streamKey: PERSONAL_STREAM_KEY })}
              onSetupNotifications={() => setScreen("settings")}
              indexStatusByKey={s.indexStatusByKey}
              onNavigateCitation={handleNavigateCitation}
              quotaBlockedBy={quotaBlockedBy}
              quotaChecking={quotaLoading}
              onCheckQuota={() => void refreshQuotas()}
            />
          ) : null}
          {screen === "files" ? (
            <SpaceFilesPage
              online={s.status.connection === "online"}
              targetFile={personalTargetFile}
              indexStatusByKey={s.indexStatusByKey}
              onReviseWithAgent={(docPath) => {
                setPersonalReviseDoc({ path: docPath, nonce: ++navNonceRef.current });
                setScreen("dialog");
              }}
            />
          ) : null}
          {screen === "folders" ? <Folders roots={s.roots} filesEnabled={s.filesEnabled} allowRoots={s.status.policy?.allowRoots === true} /> : null}
          {screen === "tasks" ? <RecurringTasks /> : null}
          {screen === "log" ? <OpsLog /> : null}
          {screen === "settings" ? <Settings /> : null}
          {typeof screen === "object" ? (
            <SpaceWorkspace
              spaces={spaces}
              onSelectSpace={selectSpace}
              compact={compact}
              spaceId={screen.spaceId}
              online={s.status.connection === "online"}
              dialogs={s.dialogs}
              attachments={s.attachments}
              version={s.spacesVersion}
              selfUserId={s.status.session.userId}
              targetThread={spaceTargetThread}
              targetFile={spaceTargetFile}
              onActiveThreadChange={handleActiveThreadChange}
              onThreadLoaded={handleThreadLoaded}
              onRemoveAttachment={handleRemoveAttachment}
              onSent={handleThreadSent}
              indexStatusByKey={s.indexStatusByKey}
              onNavigateCitation={handleNavigateCitation}
              quotaBlockedBy={quotaBlockedBy}
              quotaChecking={quotaLoading}
              onCheckQuota={() => void refreshQuotas()}
            />
          ) : null}
        </div>
      </section>
      <WorkspaceSearchPalette
        key={searchSessionKey}
        open={searchOpen}
        online={s.status.connection === "online"}
        activeSpaceId={typeof screen === "object" ? screen.spaceId : null}
        onClose={() => setSearchOpen(false)}
        onSelect={handleSearchSelect}
      />
    </div>
    </PagePreviewOcclusionProvider>
  );
}

function Banner({ tone, testId, children }: { tone: "warn" | "muted" | "error"; testId?: string; children: ReactNode }) {
  return (
    <div
      data-testid={testId}
      className={cn(
        "flex items-center gap-2 border-b px-4 py-2 text-xs",
        tone === "warn" && "border-amber-500/20 bg-amber-500/10 text-warning",
        tone === "muted" && "border-border bg-muted/50 text-muted-foreground",
        tone === "error" && "border-red-500/20 bg-red-500/10 text-danger",
      )}
    >
      <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
      {children}
    </div>
  );
}

/**
 * Large "meridian0" wordmark revealing a wave video through the letters. The wordmark layer uses
 * a black background and white letters with multiply blend over video: black stays black, video shows through.
 */
function VideoWordmark({ compact = false }: { compact?: boolean }) {
  const Tag = compact ? "span" : "h1";
  const busy = useRef(false);
  // Reassemble on click: letter animations play in reverse (letters scatter), then forward again, faster than the first time.
  const reassemble = async (e: React.MouseEvent<HTMLElement>) => {
    if (busy.current) return;
    const anims = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(".fly-letter")).flatMap((el) => el.getAnimations());
    if (anims.length === 0) return;
    busy.current = true;
    try {
      // Reassembly is 40% faster than the initial reveal.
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
      // animation was cancelled (screen changed) — do nothing
    } finally {
      busy.current = false;
    }
  };
  return (
    <Tag
      className={cn("wordmark relative isolate overflow-hidden select-none", compact ? "inline-block min-w-0" : "w-fit shrink-0 cursor-pointer")}
      aria-label="meridian0"
      onClick={compact ? undefined : (e) => void reassemble(e)}
      data-testid={compact ? undefined : "wordmark"}
    >
      {/* Persistent backing: letters remain visible even where the wave frame is dark. */}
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
            ? "bg-black px-0.5 pb-[0.12em] text-[1.4rem] leading-[1.05] tracking-[-0.04em]"
            : "bg-black px-[0.06em] pt-[0.05em] pb-[0.22em] text-center whitespace-nowrap text-[min(12.5vw,18vh,9.5rem)] leading-[1] tracking-[-0.045em]",
        )}
      >
        {compact
          ? "meridian0"
          : Array.from("meridian0").map((ch, i) => (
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
  // Login complete: letters fly back out along their trajectories (faster than they flew in).
  useEffect(() => {
    if (!leaving) return;
    for (const el of document.querySelectorAll<HTMLElement>(".fly-letter"))
      for (const a of el.getAnimations()) {
        a.playbackRate = -1.6;
        a.play();
      }
  }, [leaving]);
  return (
    <main className="flex h-full flex-col items-center overflow-y-auto bg-background p-6 text-foreground" data-testid="login" data-leaving={String(leaving)}>
      <div className="my-auto flex w-full max-w-sm shrink-0 flex-col items-center text-center">
        <Noli pose="wave" className="login-rest mb-[2vh]" />
        <div className="flex w-max items-center justify-center gap-[1.5vw]">
          <SpringLogo className="size-[min(10vw,14.4vh,7.5rem)] shrink-0" />
          <VideoWordmark />
        </div>
        <div className="login-rest flex w-full flex-col items-center">
          <p className="anim-rise mt-3 text-sm text-muted-foreground [--delay:1350ms]">{t("Ваш рабочий помощник. Вход — через учётную запись организации.")}</p>
          {reason ? (
            <p className="mt-6 w-full rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-sm text-danger" data-testid="login-reason">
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
          <p className="anim-fade mt-4 text-xs text-muted-foreground [--delay:1600ms]">{t("Откроется браузер со страницей входа вашей организации.")}</p>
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
  spaces,
  selfUserId,
  focusTarget,
  historical,
  navNotice,
  reviseDoc,
  onExitHistorical,
  onDismissNotice,
  onRemoveAttachment,
  onSent,
  onSetupNotifications,
  indexStatusByKey,
  onNavigateCitation,
  quotaBlockedBy = null,
  quotaChecking = false,
  onCheckQuota,
}: {
  dialog: DialogState;
  attachments: readonly AttachmentEvent[];
  online: boolean;
  spaces?: readonly SpaceSummary[];
  selfUserId?: string;
  focusTarget?: MessageFocusTarget | null;
  historical?: { state: HistoricalContextState; nonce: number } | null;
  navNotice?: string | null;
  reviseDoc?: { readonly path: string; readonly nonce: number } | null;
  onExitHistorical?: () => void;
  onDismissNotice?: () => void;
  onRemoveAttachment: (id: string) => void;
  onSent: () => void;
  onSetupNotifications: () => void;
  indexStatusByKey?: Readonly<Record<string, IndexStatus>>;
  onNavigateCitation?: (citation: CitationRef) => void;
  quotaBlockedBy?: QuotaExceededDetail | null;
  quotaChecking?: boolean;
  onCheckQuota?: () => void;
}) {
  const t = useT();
  const [text, setText] = useState("");
  const [fileMsg, setFileMsg] = useState<string | null>(null);
  const [dbCitationNotice, setDbCitationNotice] = useState<CitationRef | null>(null);
  const [previewTarget, setPreviewTarget] = useState<{
    path: string;
    spaceId?: string;
    sourceScope?: string;
    versionId?: string;
    page?: ArtifactPageMeta;
    doc?: ArtifactDocMeta;
    anchor?: PreviewAnchor;
    verified?: boolean;
    contextLevel?: import("@/lib/api").ContextLevel;
    departmentName?: string;
    expiresAt?: string;
    expired?: boolean;
  } | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastReviseNonceRef = useRef<number | null>(null);
  const build = usePageBuildPreview(dialog.items);
  const inspectBuild = (runId: string) => {
    setPreviewTarget(null);
    build.open(runId);
  };
  const files = useSpaceFileActions(setFileMsg);
  const { dragging, dropHandlers, attachDroppedFiles } = useFileDrop({
    enabled: online,
    onError: setFileMsg,
    t,
  });
  const openAttachment = (path: string) =>
    isTextPreviewablePath(path) || isDocxPath(path) || isPdfPath(path) || isImagePath(path) || isTabularPath(path)
      ? setPreviewTarget({ path })
      : files.open(path);
  const handleOpenCitation = useCallback(
    (c: CitationRef) => {
      if (c.anchor.kind === "message") {
        onNavigateCitation?.(c);
        return;
      }
      if (c.anchor.kind === "db") {
        setDbCitationNotice(c);
        return;
      }
      setDbCitationNotice(null);
      const targetPath = c.filePath ?? c.sourceId;
      const isCrossScope = Boolean(c.scope && !c.scope.startsWith("personal:"));
      const sourceScope = isCrossScope || c.versionId || c.contextId ? c.scope : undefined;
      const targetSpaceId = !sourceScope
        ? (c.spaceId ?? (c.scope.startsWith("shared:") ? c.scope.slice("shared:".length) : undefined))
        : undefined;
      setPreviewTarget({
        path: targetPath,
        ...(targetSpaceId ? { spaceId: targetSpaceId } : {}),
        ...(sourceScope ? { sourceScope } : {}),
        ...(c.versionId ? { versionId: c.versionId } : {}),
        anchor: c.anchor,
        ...(c.verified !== undefined ? { verified: c.verified } : {}),
        ...(c.level ? { contextLevel: c.level } : {}),
        ...(c.departmentName ? { departmentName: c.departmentName } : {}),
        ...(c.expiresAt ? { expiresAt: c.expiresAt } : {}),
        ...(c.expired !== undefined ? { expired: c.expired } : {}),
      });
    },
    [onNavigateCitation],
  );
  const handleReviseWithAgent = useCallback(
    (docPath: string) => {
      const prompt = t("Доработай документ {path}: ", { path: docPath });
      setText((prev) => (prev.includes(docPath) ? prev : `${prev ? `${prev}\n` : ""}${prompt}`));
      inputRef.current?.focus();
    },
    [t],
  );
  useEffect(() => {
    if (!reviseDoc || lastReviseNonceRef.current === reviseDoc.nonce) return;
    lastReviseNonceRef.current = reviseDoc.nonce;
    setPreviewTarget({ path: reviseDoc.path });
    handleReviseWithAgent(reviseDoc.path);
  }, [handleReviseWithAgent, reviseDoc]);
  const uploading = attachments.some((a) => a.state === "uploading");
  const ready = attachments.flatMap((a) => (a.state === "ready" && a.path ? [a.path] : []));
  const end = useRef<HTMLDivElement>(null);
  const { ref: scroller, lenis } = useSmoothScroll<HTMLDivElement>();
  const openLink = (url: string) => void api()?.openLink(url);
  const { highlightedMessageId, hasActiveFocus } = useMessageFocus(
    scroller,
    historical ? null : focusTarget,
    dialog.items.length,
    lenis,
  );
  useEffect(() => {
    if (historical || hasActiveFocus) return;
    // In recent Chromium, scrollIntoView returns a Promise; the effect must not return it to React.
    if (lenis.current && end.current) lenis.current.scrollTo(end.current, { offset: 0, duration: 0.9 });
    else void end.current?.scrollIntoView?.({ block: "end" });
  }, [dialog.items.length, hasActiveFocus, historical, lenis]);

  const send = (q: string) => {
    const v = q.trim() || (ready.length > 0 ? t("Посмотри приложенные файлы.") : "");
    if (!v || uploading || Boolean(quotaBlockedBy)) return;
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
    <div className="preview-split relative flex h-full min-h-0 overflow-clip rtl:flex-row-reverse">
      <div className="chat-pane relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden" data-testid="dialog-main" {...dropHandlers}>
        {dragging && online && !historical ? (
          <div
            data-testid="dialog-drop-overlay"
            className="pointer-events-none absolute inset-3 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-foreground/60 bg-background/80 backdrop-blur-[1px]"
          >
            <div className="flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 text-sm font-medium text-foreground shadow-lg">
              <Paperclip className="h-4 w-4" />
              <span>{t("Перетащите файлы сюда, чтобы приложить")}</span>
            </div>
          </div>
        ) : null}
        {navNotice ? (
          <div
            data-testid="search-nav-notice"
            className="flex items-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs text-warning"
          >
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 text-start">{navNotice}</span>
            {onDismissNotice ? (
              <button
                type="button"
                onClick={onDismissNotice}
                aria-label={t("Закрыть")}
                className="rounded-full p-1 text-warning hover:bg-amber-500/20"
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        ) : null}
        {historical ? (
          <HistoricalContextView
            state={historical.state}
            openLink={openLink}
            onOpenCitation={handleOpenCitation}
            onReturn={() => onExitHistorical?.()}
            focusNonce={historical.nonce}
          />
        ) : (
        <>
        <div ref={scroller} className="flex-1 overflow-y-auto" data-testid="feed">
        <div className="flex min-h-full flex-col">
          {empty ? (
            <div className="chat-welcome mx-auto my-auto flex w-full max-w-[50rem] flex-col items-center px-6 py-8 text-center">
              <div className="chat-greeting flex max-w-full flex-col items-center">
                <Noli pose="hello" />
                <div>
                  <p className="mb-1 mt-2 text-sm font-medium text-muted-foreground">{t("Привет, я Нолик!")}</p>
                  <MaskedHeading text={t("Чем помочь?")} className="text-4xl font-semibold tracking-tight" />
                </div>
              </div>
              <p className="anim-rise mt-3 text-[17px] text-muted-foreground [--delay:200ms]">
                {t("Поручите задачу — помощник выполнит её и сообщит о результате, даже если приложение закрыто.")}
              </p>
              <NotificationPrompt onSetup={onSetupNotifications} />
              <div className="stagger mt-6 w-full border-t border-border">
                {SUGGESTIONS.map((key) => t(key)).map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={Boolean(quotaBlockedBy)}
                    onClick={() => send(q)}
                    className="row-hover anim-rise flex w-full items-center gap-4 border-b border-border px-2 py-3 last:border-b-0 text-start text-lg text-foreground/80 transition-colors duration-500 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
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
            <div className="chat-column mx-auto w-full max-w-chat space-y-5 px-6 py-6" data-testid="dialog-column">
              {groupDialogItems(dialog.items).map((entry) => {
                if (entry.kind === "tool-group") {
                  return <ToolActivityLine key={`tg-${entry.id}`} tools={entry.tools} testId="tool" className="ms-10" />;
                }
                const it = entry.item;
                switch (it.kind) {
                  case "user": {
                    const highlighted = highlightedMessageId === it.id;
                    return (
                      <div
                        key={`u-${it.id}`}
                        data-message-id={it.id}
                        data-search-highlighted={highlighted ? "true" : undefined}
                        className={cn(
                          "anim-rise flex justify-end rounded-3xl transition-all duration-300",
                          highlighted && "bg-amber-400/15 p-1 ring-2 ring-amber-400/70",
                        )}
                      >
                        <div className="max-w-[80%] rounded-3xl [overflow-wrap:anywhere] bg-secondary px-5 py-2.5 text-lg leading-relaxed" data-testid="msg-user" data-status={it.status}>
                          <p className="whitespace-pre-wrap"><MascotText text={it.text} /></p>
                          {it.attachments?.length ? <SentAttachments paths={it.attachments} onOpen={openAttachment} /> : null}
                          {it.status === "sending" ? <p className="mt-1 text-xs text-muted-foreground">{t("Отправка…")}</p> : null}
                          {it.status === "failed" ? (
                            <p className="mt-1 flex items-center gap-1 text-xs text-danger">
                              {t("Не отправлено.")}
                              <button type="button" className="inline-flex items-center gap-1 underline" data-testid="retry" onClick={() => void api()?.retryMessage(it.id)}>
                                <RotateCw className="h-3 w-3" /> {t("Повторить")}
                              </button>
                            </p>
                          ) : null}
                        </div>
                      </div>
                    );
                  }
                  case "assistant": {
                    const highlighted = highlightedMessageId === it.id;
                    return (
                      <div
                        key={`a-${it.id}`}
                        data-message-id={it.id}
                        data-search-highlighted={highlighted ? "true" : undefined}
                        className={cn(
                          "anim-rise flex gap-3 rounded-2xl transition-all duration-300",
                          highlighted && "bg-amber-400/15 p-1.5 ring-2 ring-amber-400/70",
                        )}
                        data-testid="msg-assistant"
                        data-final={String(it.final)}
                      >
                        <OrchestratorAvatar size="lg" spin={!it.final} className="mt-0.5" />
                        <div className="min-w-0 flex-1 text-lg leading-relaxed">
                          <Markdown text={it.text} openLink={openLink} citations={it.citations} onOpenCitation={handleOpenCitation} />
                          <CitationList citations={it.citations} onOpenCitation={handleOpenCitation} />
                        </div>
                      </div>
                    );
                  }
                  case "tool":
                    if (it.artifact && it.outcome === "ok") {
                      const path = it.artifact.path;
                      const page = it.artifact.page;
                      const doc = it.artifact.doc;
                      return (
                        <ArtifactCard
                          key={`t-${it.id}`}
                          title={it.artifact.title}
                          mediaType={it.artifact.mediaType}
                          path={path}
                          page={page}
                          doc={doc}
                          indexStatus={indexStatusByKey?.[contextIndexKey(path)]}
                          onOpen={() => setPreviewTarget({ path, page, doc })}
                          onSave={() => files.save(path)}
                        />
                      );
                    }
                    return null;
                  case "page_progress":
                    return <PageProgressCard key={`pp-${it.id}`} item={it} onInspect={() => inspectBuild(it.runId)} className="ms-10" />;
                  case "task": {
                    const k = dialog.tasks[it.id];
                    if (!k) return null;
                    const done = FINAL.has(k.status);
                    return (
                      <div
                        key={`k-${it.id}`}
                        className="chat-card anim-rise row-hover ms-10 flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-sm"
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
                  case "quota_exceeded":
                    return (
                      <QuotaExceededCard
                        key={`qe-${it.id}`}
                        quota={it.quota}
                        onCheckStatus={onCheckQuota}
                        checking={quotaChecking}
                        className="ms-10"
                      />
                    );
                  case "approval": {
                    const a = dialog.approvals[it.id];
                    if (!a) return null;
                    return (
                      <div
                        key={`p-${it.id}`}
                        className={cn(
                          "chat-card anim-rise ms-10 flex items-center gap-3 rounded-2xl border px-4 py-3 text-sm",
                          a.outcome === undefined ? "border-foreground/40 bg-foreground/[0.06]" : "border-border bg-card",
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
      {dbCitationNotice ? (
        <div className="px-6 pt-2">
          <DbCitationNotice citation={dbCitationNotice} onClose={() => setDbCitationNotice(null)} />
        </div>
      ) : null}
      <form
        onSubmit={submit}
        className="chat-composer mx-auto w-full max-w-chat px-6 pb-5"
        data-testid="composer"
      >
        <ContextBar
          selfUserId={selfUserId}
          online={online}
          canAttach={true}
          spaces={spaces}
          onOpenFile={(req) =>
            setPreviewTarget({
              path: req.path,
              ...(req.spaceId ? { spaceId: req.spaceId } : {}),
              ...(req.sourceScope ? { sourceScope: req.sourceScope } : {}),
              ...(req.versionId ? { versionId: req.versionId } : {}),
              ...(req.verified !== undefined ? { verified: req.verified } : {}),
              ...(req.contextLevel ? { contextLevel: req.contextLevel } : {}),
              ...(req.departmentName ? { departmentName: req.departmentName } : {}),
              ...(req.expiresAt ? { expiresAt: req.expiresAt } : {}),
              ...(req.expired !== undefined ? { expired: req.expired } : {}),
            })
          }
        />
        {quotaBlockedBy && onCheckQuota ? (
          <QuotaLockBanner quota={quotaBlockedBy} onCheckStatus={onCheckQuota} checking={quotaChecking} />
        ) : null}
        {fileMsg ? (
          <p className="mb-2 text-xs text-danger" data-testid="file-msg">
            {fileMsg}
          </p>
        ) : null}
        {attachments.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-2" data-testid="attachments">
            {attachments.map((a) => (
              <AttachmentChip
                key={a.id}
                a={a}
                indexStatus={a.path ? indexStatusByKey?.[contextIndexKey(a.path)] : undefined}
                onRemove={() => onRemoveAttachment(a.id)}
              />
            ))}
          </div>
        ) : null}
        <div
          className={cn(
            "chat-input-box flex items-end gap-3 rounded-3xl border border-input bg-card px-5 pt-4 pb-3 transition-[border-color,box-shadow] duration-500 focus-within:border-foreground/60 focus-within:ring-4 focus-within:ring-foreground/5",
            dragging && "border-foreground/70 ring-4 ring-foreground/10 light:outline-2 light:outline-ring",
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
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-500 hover:bg-primary hover:text-primary-foreground disabled:opacity-30"
          >
            <Paperclip className="h-4 w-4" />
          </button>
          <EmojiPicker input={inputRef} onInsert={setText} />
          <textarea
            ref={inputRef}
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
            className="max-h-72 min-h-28 min-w-0 flex-1 resize-none self-stretch bg-transparent align-top text-lg leading-7 outline-none placeholder:text-muted-foreground"
            data-testid="input"
          />
          <button
            type="submit"
            data-testid="send"
            aria-label={t("Отправить")}
            disabled={Boolean(quotaBlockedBy) || uploading || (text.trim() === "" && ready.length === 0)}
            className="group grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-[transform,opacity] duration-500 [transition-timing-function:var(--ease-out)] hover:scale-110 active:scale-95 disabled:scale-90 disabled:opacity-25"
          >
            <ArrowUp className="h-4 w-4 transition-transform duration-500 group-hover:-translate-y-0.5" />
          </button>
        </div>
        <p className="mt-2 text-center text-xs text-muted-foreground">{t("Enter — отправить, Shift+Enter — новая строка. Файлы можно перетащить сюда.")}</p>
      </form>
        </>
        )}
      </div>
      {previewTarget ? (
        <FilePreviewPane
          path={previewTarget.path}
          spaceId={previewTarget.spaceId}
          sourceScope={previewTarget.sourceScope}
          versionId={previewTarget.versionId}
          canEdit={online && !previewTarget.sourceScope && !previewTarget.versionId}
          page={previewTarget.page}
          anchor={previewTarget.anchor}
          verified={previewTarget.verified}
          contextLevel={previewTarget.contextLevel}
          departmentName={previewTarget.departmentName}
          expiresAt={previewTarget.expiresAt}
          expired={previewTarget.expired}
          onClose={() => { setPreviewTarget(null); build.close(); }}
          onOpenExternal={() => void api()?.openSpaceFile(previewTarget.path, previewTarget.spaceId)}
          onSave={() => void api()?.saveSpaceFile(previewTarget.path, previewTarget.spaceId)}
          onPathChange={(nextPath, page) => setPreviewTarget({ path: nextPath, spaceId: previewTarget.spaceId, page })}
          onReviseWithAgent={!previewTarget.sourceScope ? handleReviseWithAgent : undefined}
        />
      ) : build.item ? (
        <FilePreviewPane progress={build.item} onClose={build.close} />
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
      <span className="h-5 w-9 rounded-full bg-secondary transition-colors duration-500 peer-checked:bg-primary" />
      <span className="absolute start-0.5 h-4 w-4 rounded-full bg-foreground transition-[transform,background-color] duration-500 [transition-timing-function:var(--ease-snap)] peer-checked:translate-x-4 peer-checked:bg-primary-foreground rtl:peer-checked:-translate-x-4" />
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
                {!r.available ? <span className="ms-2 text-xs font-normal text-danger">{t("недоступна")}</span> : null}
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
              className="rounded-full p-2 text-muted-foreground transition-[background-color,color,transform] duration-500 hover:rotate-90 hover:bg-primary hover:text-primary-foreground"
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
                  <td className={cn("px-4 py-2", e.outcome === "ok" ? "text-success" : "text-danger")}>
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
