"use client";

import type { SpaceStartup } from "@/lib/space-startup";
import { measureSpace, openingThread, historyReady } from "@/lib/space-timing";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AtSign, Bell, BellOff, Bot, FolderKanban, Layers, MessageSquare, Plus, Trash2, Users } from "lucide-react";
import { computeOtherReadWatermark, spaceStreamKey, type ThreadNotifyMode } from "../../src/shared/spaces";
import {
  api,
  type AttachmentEvent,
  type CitationRef,
  type DialogState,
  type IndexStatus,
  type QuotaExceededDetail,
  type SpaceDetails,
  type SpaceRole,
  type SpaceSummary,
  type ThreadSummary,
} from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SpaceContextsPage } from "@/components/space-contexts";
import { SpaceFilesPage } from "@/components/space-files";
import { SpaceMembersPage } from "@/components/space-members";
import { SpaceRosterPage } from "@/components/space-roster";
import { SpaceThreadView } from "@/components/space-thread";
import type { FileNavigationTarget, MessageFocusTarget } from "@/components/historical-context";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

type SpaceTab = "threads" | "files" | "contexts" | "roster" | "members";

function roleTitle(role: SpaceRole, t: ReturnType<typeof useT>): string {
  if (role === "owner") return t("Владелец");
  if (role === "editor") return t("Редактор");
  return t("Наблюдатель");
}

function nextNotifyMode(m: ThreadNotifyMode | undefined): ThreadNotifyMode {
  if (m === "mentions") return "muted";
  if (m === "muted") return "all";
  return "mentions";
}

export interface SpaceThreadNavTarget {
  readonly nonce: number;
  readonly threadId: string;
  readonly focusMessageId?: string;
  readonly seq?: number;
}

/** Workspace for the selected shared space: threads, files, agent/MCP registry, members. */
export function SpaceWorkspace({
  startup,
  compact = false,
  spaces,
  onSelectSpace,
  directAction,
  spaceId,
  online,
  dialogs,
  attachments,
  version = 0,
  selfUserId,
  selfAvatar,
  targetThreadId,
  targetTab,
  targetThread,
  targetFile,
  onActiveThreadChange,
  onThreadLoaded,
  onRemoveAttachment,
  onSent,
  indexStatusByKey,
  onNavigateCitation,
  quotaBlockedBy = null,
  quotaChecking = false,
  onCheckQuota,
}: {
  startup?: SpaceStartup;
  compact?: boolean;
  spaces?: readonly SpaceSummary[];
  directAction?: (id:string) => (()=>void) | undefined;
  onSelectSpace?: (id: string) => void;
  spaceId: string;
  online: boolean;
  dialogs?: Readonly<Record<string, DialogState>>;
  attachments: readonly AttachmentEvent[];
  version?: number;
  selfUserId?: string;
  selfAvatar?: string | null;
  targetThreadId?: string;
  targetTab?: { tab: SpaceTab; nonce: number } | null;
  targetThread?: SpaceThreadNavTarget | null;
  targetFile?: FileNavigationTarget | null;
  onActiveThreadChange?: (spaceId: string, threadId: string | null) => void;
  onThreadLoaded: (streamKey: string, dialog: DialogState) => void;
  onRemoveAttachment: (id: string) => void;
  onSent: (streamKey: string) => void;
  indexStatusByKey?: Readonly<Record<string, IndexStatus>>;
  onNavigateCitation?: (citation: CitationRef) => void;
  quotaBlockedBy?: QuotaExceededDetail | null;
  quotaChecking?: boolean;
  onCheckQuota?: () => void;
}) {
  const t = useT();
  const opened = useRef(performance.now());
  useEffect(() => { opened.current = performance.now(); }, [spaceId]);
  const [focusUserId, setFocusUserId] = useState<string>();
  const [focusContextId, setFocusContextId] = useState<string>();
  const [contextsRefreshNonce, setContextsRefreshNonce] = useState(0);
  const [tab, setTab] = useState<SpaceTab>("threads");
  const [loadedSpace, setSpace] = useState<SpaceDetails | null>(null);
  const space = useMemo(() => {
    if (!loadedSpace || selfAvatar === undefined || !selfUserId) return loadedSpace;
    return { ...loadedSpace, members: loadedSpace.members.map(m =>
      m.userId === selfUserId || m.ref === selfUserId ? { ...m, avatarUrl: selfAvatar } : m) };
  }, [loadedSpace, selfAvatar, selfUserId]);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  // A hint starts the normal authorized subscription early. Only fresh listing rows are rendered.
  const [activeThreadId, setActiveThreadId] = useState<string | null>(() =>
    targetThread?.threadId ?? targetThreadId ?? startup?.hint(spaceId) ?? null);
  const [loadedStreamKey, setLoadedStreamKey] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [creatingThread, setCreatingThread] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingThreadId, setDeletingThreadId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviseDoc, setReviseDoc] = useState<{ readonly path: string; readonly nonce: number } | null>(null);
  const reviseNonceRef = useRef(0);
  const loadSeqRef = useRef(0);
  const lastHandledThreadNonceRef = useRef<number | null>(null);
  const lastHandledFileNonceRef = useRef<number | null>(null);
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const effectiveTargetThreadId = targetThread?.threadId ?? targetThreadId;
  const effectiveTargetThreadIdRef = useRef(effectiveTargetThreadId);
  effectiveTargetThreadIdRef.current = effectiveTargetThreadId;

  const loadWorkspace = useCallback(() => {
    const seq = ++loadSeqRef.current;
    setError(null);
    const started = performance.now();
    const preview = startup?.take(spaceId);
    const card = preview?.card ?? api()?.getSpace(spaceId);
    const listing = preview?.threads ?? api()?.listThreads(spaceId);
    const failed = () => {
      if (seq === loadSeqRef.current) setError(t("Не удалось загрузить пространство."));
    };
    void card?.then((r) => {
        if (seq !== loadSeqRef.current) return;
        if (r?.ok) {
          setSpace(r.value);
          measureSpace("card", started);
        }
        else if (r) setError(r.error.message || t("Не удалось загрузить пространство."));
      }, failed);
    void listing?.then((r) => {
        if (seq !== loadSeqRef.current) return;
        if (r?.ok) {
          measureSpace("list", started);
          setThreads(r.value);
          setActiveThreadId((prev) => {
            const preferred = effectiveTargetThreadIdRef.current;
            if (preferred && r.value.some((th) => th.id === preferred)) return preferred;
            return prev && r.value.some((th) => th.id === prev) ? prev : (r.value[0]?.id ?? null);
          });
        } else if (r) {
          setError((prev) => prev ?? (r.error.message || t("Не удалось загрузить пространство.")));
        }
      }, failed);
  }, [spaceId, startup, t]);

  const previousSpace = useRef(spaceId);
  useEffect(() => {
    if (previousSpace.current === spaceId) return;
    previousSpace.current = spaceId;
    setFocusUserId(undefined);
    setFocusContextId(undefined);
    setActiveThreadId(null);
    setLoadedStreamKey(null);
    setThreads([]);
    setSpace(null);
    setConfirmDeleteId(null);
    setDeletingThreadId(null);
    setTab("threads");
  }, [spaceId]);

  useEffect(() => {
    if (!online) return;
    loadWorkspace();
    // Empty threads produce no activity event until the first message.
    const refresh = () => {
      if (!document.hidden) loadWorkspace();
    };
    window.addEventListener("focus", refresh);
    return () => {
      loadSeqRef.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [loadWorkspace, online, version]);

  useEffect(() => {
    if (targetThread) {
      if (lastHandledThreadNonceRef.current === targetThread.nonce) return;
      lastHandledThreadNonceRef.current = targetThread.nonce;
      setTab("threads");
      setActiveThreadId(targetThread.threadId);
    } else if (targetThreadId) {
      setTab("threads");
      setActiveThreadId(targetThreadId);
    }
  }, [targetThread, targetThreadId]);

  useEffect(() => {
    if (!targetFile || lastHandledFileNonceRef.current === targetFile.nonce) return;
    lastHandledFileNonceRef.current = targetFile.nonce;
    setTab("files");
  }, [targetFile]);

  useEffect(() => {
    if (targetTab) setTab(targetTab.tab);
  }, [targetTab]);

  useEffect(() => {
    if (activeThreadId && threads.some(th => th.id === activeThreadId && th.spaceId === spaceId))
      startup?.remember(spaceId, activeThreadId);
  }, [activeThreadId, spaceId, startup, threads]);

  useEffect(() => {
    onActiveThreadChange?.(spaceId, tab === "threads" ? activeThreadId : null);
  }, [activeThreadId, onActiveThreadChange, spaceId, tab]);

  useEffect(() => {
    const a = api();
    if (!a?.onEvent) return;
    return a.onEvent((e) => {
      if (e.kind === "thread.activity" && e.event.spaceId === spaceId) {
        const ev = e.event;
        const isSelfAuthor = Boolean(selfUserId && ev.author.id === selfUserId);
        const isSelfMentioned = Boolean(selfUserId && ev.mentionedUserIds.includes(selfUserId));
        if (!threadsRef.current.some((th) => th.id === ev.threadId)) {
          loadWorkspace();
          return;
        }
        setThreads((prev) =>
          prev.map((th) => {
            if (th.id !== ev.threadId) return th;
            const seq = Math.max(th.latestSeq ?? 0, ev.seq);
            const readingNow =
              tab === "threads" &&
              activeThreadId === ev.threadId &&
              (typeof document === "undefined" || (document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus())));
            const nextLastRead = isSelfAuthor ? Math.max(th.lastReadSeq ?? 0, ev.seq) : (th.lastReadSeq ?? 0);
            const nextUnread = isSelfAuthor || readingNow ? (th.unreadCount ?? 0) : Math.max(0, seq - nextLastRead);
            const nextMentions = isSelfAuthor || readingNow ? (th.unreadMentions ?? 0) : (th.unreadMentions ?? 0) + (isSelfMentioned ? 1 : 0);
            return {
              ...th,
              updatedAt: ev.ts,
              messageCount: Math.max(th.messageCount, seq),
              latestSeq: seq,
              lastReadSeq: nextLastRead,
              unreadCount: nextUnread,
              unreadMentions: nextMentions,
              lastPreview: ev.preview,
            };
          }),
        );
      } else if (e.kind === "thread.read_watermark" && e.event.spaceId === spaceId) {
        const wm = e.event;
        const other = computeOtherReadWatermark(selfUserId, wm.maxReadSeq, wm.maxReadByUser, wm.secondReadSeq);
        setThreads((prev) =>
          prev.map((th) => {
            if (th.id !== wm.threadId) return th;
            const isSelf = Boolean(selfUserId && wm.readerUserId === selfUserId);
            const nextLastRead = isSelf ? Math.max(th.lastReadSeq ?? 0, wm.readerLastReadSeq) : (th.lastReadSeq ?? 0);
            const latest = th.latestSeq ?? th.messageCount;
            return {
              ...th,
              otherReadWatermark: Math.max(th.otherReadWatermark ?? 0, other),
              lastReadSeq: nextLastRead,
              ...(isSelf ? { unreadCount: Math.max(0, latest - nextLastRead), unreadMentions: 0 } : {}),
            };
          }),
        );
      }
    });
  }, [activeThreadId, loadWorkspace, selfUserId, spaceId, tab]);

  useEffect(() => {
    if (!activeThreadId || !online) return;
    const start = opened.current || performance.now();
    opened.current = 0;
    const tid = activeThreadId;
    openingThread(spaceStreamKey(spaceId, tid), start);
    let cancelled = false;
    setLoadedStreamKey(null);
    void api()
      ?.openThread({ spaceId, threadId: tid })
      .then((r) => {
        if (!cancelled && r?.ok) {
          measureSpace("subscribe", start);
          if (r.value.dialog.items.length) historyReady(r.value.streamKey);
          onThreadLoaded(r.value.streamKey, r.value.dialog);
          setLoadedStreamKey(r.value.streamKey);
        }
      });
    return () => {
      cancelled = true;
      void api()?.closeThread({ spaceId, threadId: tid });
    };
  }, [activeThreadId, onThreadLoaded, online, spaceId]);

  const createThread = async (e: FormEvent) => {
    e.preventDefault();
    if (creatingThread || !online) return;
    const title = newTitle.trim() || t("Новый тред #{n}", { n: threads.length + 1 });
    setCreatingThread(true);
    setError(null);
    try {
      const res = await api()?.createThread({ spaceId, title });
      if (res?.ok) {
        const th = res.value;
        setThreads((prev) => (prev.some((x) => x.id === th.id) ? prev : [th, ...prev]));
        setNewTitle("");
        setActiveThreadId(th.id);
      } else if (res) {
        setError(res.error.message || t("Не удалось создать тред."));
      } else {
        setError(t("Не удалось создать тред."));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Не удалось создать тред."));
    } finally {
      setCreatingThread(false);
    }
  };

  const deleteThread = async (threadId: string) => {
    if (deletingThreadId || !online) return;
    setDeletingThreadId(threadId);
    setError(null);
    try {
      const res = await api()?.deleteThread({ spaceId, threadId });
      if (res?.ok) {
        setThreads((prev) => {
          const next = prev.filter((x) => x.id !== threadId);
          setActiveThreadId((curr) => (curr === threadId ? (next[0]?.id ?? null) : curr));
          return next;
        });
        setConfirmDeleteId((curr) => (curr === threadId ? null : curr));
      } else {
        setError(res?.error.message || t("Не удалось удалить тред."));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t("Не удалось удалить тред."));
    } finally {
      setDeletingThreadId(null);
    }
  };

  if (!space) {
    return (
      <div className="grid h-full place-items-center p-6" data-testid="space-workspace">
        {error ? (
          <p className="text-sm text-danger" data-testid="space-error">
            {error}
          </p>
        ) : (
          <SpiralMark spin className="h-6 w-6" />
        )}
      </div>
    );
  }

  const canCreateThread = space.role === "owner" || space.role === "editor";
  const currentThread = threads.find((th) => th.id === activeThreadId) ?? null;
  const showThreadPicker = compact && currentThread !== null;
  const currentStreamKey = currentThread ? spaceStreamKey(spaceId, currentThread.id) : null;
  const currentDialog = currentStreamKey && dialogs ? dialogs[currentStreamKey] : undefined;
  const threadFocusTarget: MessageFocusTarget | null =
    currentThread && targetThread && targetThread.threadId === currentThread.id && targetThread.focusMessageId
      ? {
          nonce: targetThread.nonce,
          messageId: targetThread.focusMessageId,
          ...(targetThread.seq !== undefined ? { seq: targetThread.seq } : {}),
        }
      : null;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="space-workspace" data-space-id={spaceId}>
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border px-6 py-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <h1 className="truncate text-lg font-semibold tracking-tight" data-atlas="space" data-testid="space-title">
              {space.title}
            </h1>
            <span className="rounded-full bg-accent px-2.5 py-0.5 text-xs text-foreground/85" data-testid="space-role">
              {roleTitle(space.role, t)}
            </span>
          </div>
          {space.description ? <p className="mt-0.5 truncate text-xs text-muted-foreground">{space.description}</p> : null}
        </div>
        <div role="tablist" data-testid="space-tabs" className="flex flex-wrap gap-1">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "threads"}
            data-atlas-tab="threads" data-atlas="threads" data-testid="space-tab-threads"
            onClick={() => setTab("threads")}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap transition-colors",
              tab === "threads" ? "bg-primary text-primary-foreground" : "text-foreground dark:text-foreground/70 hover:bg-accent hover:text-foreground",
            )}
          >
            <MessageSquare className="h-3.5 w-3.5" /> {t("Треды")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "files"}
            data-atlas-tab="files" data-atlas="files" data-testid="space-tab-files"
            onClick={() => setTab("files")}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap transition-colors",
              tab === "files" ? "bg-primary text-primary-foreground" : "text-foreground dark:text-foreground/70 hover:bg-accent hover:text-foreground",
            )}
          >
            <FolderKanban className="h-3.5 w-3.5" /> {t("Файлы и ресурсы")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "contexts"}
            data-atlas-tab="contexts" data-atlas="contexts" data-testid="space-tab-contexts"
            onClick={() => { setFocusContextId(undefined); setTab("contexts"); }}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap transition-colors",
              tab === "contexts" ? "bg-primary text-primary-foreground" : "text-foreground dark:text-foreground/70 hover:bg-accent hover:text-foreground",
            )}
          >
            <Layers className="h-3.5 w-3.5" /> {t("Контексты")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "roster"}
            data-atlas-tab="roster" data-atlas="roster" data-testid="space-tab-roster"
            onClick={() => setTab("roster")}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap transition-colors",
              tab === "roster" ? "bg-primary text-primary-foreground" : "text-foreground dark:text-foreground/70 hover:bg-accent hover:text-foreground",
            )}
          >
            <Bot className="h-3.5 w-3.5" /> {t("Агенты и MCP")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "members"}
            data-atlas-tab="members" data-atlas="members" data-testid="space-tab-members"
            onClick={() => { setFocusUserId(undefined); setTab("members"); }}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm whitespace-nowrap transition-colors",
              tab === "members" ? "bg-primary text-primary-foreground" : "text-foreground dark:text-foreground/70 hover:bg-accent hover:text-foreground",
            )}
          >
            <Users className="h-3.5 w-3.5" /> {t("Участники")}
          </button>
        </div>
      </header>

      {error ? (
        <p className="border-b border-border bg-red-500/10 px-6 py-2 text-xs text-danger" data-testid="space-error">
          {error}
        </p>
      ) : null}

      <div className="min-h-0 flex-1">
        {tab === "threads" ? (
          <div className="flex h-full min-h-0">
            <aside hidden={showThreadPicker} className="flex w-60 shrink-0 flex-col border-e border-border bg-sidebar/40 p-3">
              {canCreateThread ? (
                <form onSubmit={(e) => void createThread(e)} data-testid="thread-create-form" className="mb-3 flex gap-1.5">
                  <input
                    type="text"
                    value={newTitle}
                    onChange={(e) => setNewTitle(e.target.value)}
                    placeholder={t("Новый тред…")}
                    data-atlas="new-thread" data-testid="thread-create-title"
                    className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus:border-foreground/40"
                  />
                  <Button
                    type="submit"
                    disabled={creatingThread || !online}
                    data-testid="thread-create-submit"
                    title={t("Создать тред")}
                    aria-label={t("Создать тред")}
                    className="h-8 shrink-0 px-2.5"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </Button>
                </form>
              ) : null}
              <div className="min-h-0 flex-1 space-y-1 overflow-y-auto" data-testid="thread-list">
                {threads.length === 0 ? (
                  <p className="px-2 py-2 text-xs text-muted-foreground" data-testid="threads-empty">
                    {t("Нет тредов")}
                  </p>
                ) : (
                  threads.map((th) =>
                    confirmDeleteId === th.id && canCreateThread ? (
                      <div
                        key={th.id}
                        data-testid="thread-delete-box"
                        className="flex flex-col gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 p-2 text-xs"
                      >
                        <span className="truncate font-medium text-danger">{th.title}</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={deletingThreadId === th.id || !online}
                            data-testid="thread-delete-confirm"
                            onClick={() => void deleteThread(th.id)}
                            className="rounded-md bg-red-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-red-500 disabled:opacity-40"
                          >
                            {t("Удалить")}
                          </button>
                          <button
                            type="button"
                            disabled={deletingThreadId === th.id}
                            data-testid="thread-delete-cancel"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
                          >
                            {t("Отмена")}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div key={th.id} className="group flex items-center gap-1">
                        <button
                          type="button"
                          data-atlas="thread" data-testid="thread-item"
                          data-thread-id={th.id}
                          aria-current={activeThreadId === th.id ? "true" : undefined}
                          onClick={() => setActiveThreadId(th.id)}
                          className={cn(
                            "nav-item nav-entry flex min-w-0 flex-1 items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-start text-sm transition-colors",
                            activeThreadId === th.id ? "bg-accent text-accent-foreground" : "text-foreground/75 hover:bg-accent/50 hover:text-foreground",
                          )}
                        >
                          <span className={cn("min-w-0 flex-1 truncate", (th.unreadCount ?? 0) > 0 && activeThreadId !== th.id && "font-semibold text-foreground")}>
                            {th.title}
                          </span>
                          {(th.unreadMentions ?? 0) > 0 ? (
                            <span
                              data-testid="thread-mentions"
                              className="shrink-0 rounded-full bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-info"
                            >
                              @
                            </span>
                          ) : null}
                          {(th.unreadCount ?? 0) > 0 ? (
                            <span
                              data-testid="thread-unread"
                              className={cn(
                                "shrink-0 min-w-[18px] rounded-full px-1.5 py-0.5 text-center text-[10px] font-semibold tabular-nums",
                                th.notifyMode === "muted" ? "bg-muted text-muted-foreground" : "bg-sky-700 text-white",
                              )}
                            >
                              {th.unreadCount}
                            </span>
                          ) : th.messageCount > 0 ? (
                            <span className="shrink-0 text-[11px] text-muted-foreground">{th.messageCount}</span>
                          ) : null}
                        </button>
                        <button
                          type="button"
                          disabled={!online}
                          data-testid="thread-notify-mode"
                          data-mode={th.notifyMode ?? "all"}
                          aria-label={t("Режим уведомлений")}
                          title={
                            th.notifyMode === "muted"
                              ? t("Уведомления: выключены")
                              : th.notifyMode === "mentions"
                                ? t("Уведомления: только @упоминания")
                                : t("Уведомления: все сообщения")
                          }
                          onClick={() => {
                            const nextMode = nextNotifyMode(th.notifyMode);
                            setThreads((prev) => prev.map((x) => (x.id === th.id ? { ...x, notifyMode: nextMode } : x)));
                            void api()?.setThreadNotifyMode?.({ spaceId, threadId: th.id, mode: nextMode });
                          }}
                          className={cn(
                            "shrink-0 rounded-md p-1.5 text-muted-foreground transition-opacity hover:bg-accent hover:text-foreground disabled:opacity-40",
                            th.notifyMode && th.notifyMode !== "all" ? "opacity-90" : "opacity-0 group-hover:opacity-100 focus:opacity-100",
                          )}
                        >
                          {th.notifyMode === "muted" ? (
                            <BellOff className="h-3.5 w-3.5" />
                          ) : th.notifyMode === "mentions" ? (
                            <AtSign className="h-3.5 w-3.5 text-info" />
                          ) : (
                            <Bell className="h-3.5 w-3.5" />
                          )}
                        </button>
                        {canCreateThread ? (
                          <button
                            type="button"
                            disabled={!online || deletingThreadId !== null}
                            data-testid="thread-delete"
                            aria-label={t("Удалить тред")}
                            title={t("Удалить тред")}
                            onClick={() => setConfirmDeleteId(th.id)}
                            className={cn(
                              "shrink-0 rounded-md p-1.5 text-muted-foreground transition-opacity hover:bg-red-500/15 hover:text-danger disabled:opacity-40",
                              activeThreadId === th.id ? "opacity-75 group-hover:opacity-100" : "opacity-0 group-hover:opacity-100 focus:opacity-100",
                            )}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        ) : null}
                      </div>
                    ),
                  )
                )}
              </div>
            </aside>
            <div className="min-w-0 flex-1">
              {currentThread ? (
                <SpaceThreadView
                  spaceId={spaceId}
                  spaceTitle={space.title}
                  threadId={currentThread.id}
                  threadTitleText={currentThread.title}
                  threadTitle={showThreadPicker ? (
                    <select
                      data-testid="thread-picker"
                      aria-label={t("Треды")}
                      value={currentThread.id}
                      onChange={(e) => setActiveThreadId(e.target.value)}
                      className="max-w-full rounded-md bg-background pe-1 py-0.5 font-medium text-foreground"
                    >
                      {threads.map((th) => (
                        <option key={th.id} value={th.id}>
                          {th.title}{th.unreadCount ? ` (${th.unreadCount})` : ""}
                        </option>
                      ))}
                    </select>
                  ) : currentThread.title}
                  spaceRole={space.role}
                  selfUserId={selfUserId}
                  latestSeq={currentThread.latestSeq ?? currentThread.messageCount}
                  lastReadSeq={currentThread.lastReadSeq}
                  otherReadWatermark={currentThread.otherReadWatermark}
                  unreadMentions={currentThread.unreadMentions}
                  onMarkedRead={(seq) =>
                    setThreads((prev) =>
                      prev.map((x) => {
                        if (x.id !== currentThread.id) return x;
                        const nextLastRead = Math.max(x.lastReadSeq ?? 0, seq);
                        const latest = Math.max(x.latestSeq ?? x.messageCount, seq);
                        return {
                          ...x,
                          lastReadSeq: nextLastRead,
                          latestSeq: latest,
                          unreadCount: Math.max(0, latest - nextLastRead),
                          unreadMentions: 0,
                        };
                      }),
                    )
                  }
                  members={space.members}
                  threads={threads}
                  spaces={spaces}
                  onOpenReference={(ref) => {
                    if (ref.kind === "user") {
                      setFocusUserId(ref.id);
                      setTab("members");
                    } else if (ref.kind === "thread") setActiveThreadId(ref.id);
                    else if (ref.kind === "space") onSelectSpace?.(ref.id);
                  }}
                  agents={space.agents}
                  dialog={currentDialog}
                  attachments={attachments}
                  online={online}
                  focusTarget={threadFocusTarget}
                  reviseDoc={reviseDoc}
                  threadLoaded={currentStreamKey !== null && loadedStreamKey === currentStreamKey}
                  onRemoveAttachment={onRemoveAttachment}
                  onSent={onSent}
                  indexStatusByKey={indexStatusByKey}
                  onNavigateCitation={onNavigateCitation}
                  onOpenContextsTab={(ctxId) => {
                    setFocusContextId(ctxId);
                    setTab("contexts");
                  }}
                  contextsRefreshNonce={contextsRefreshNonce}
                  onContextsChanged={() => setContextsRefreshNonce((n) => n + 1)}
                  quotaBlockedBy={quotaBlockedBy}
                  quotaChecking={quotaChecking}
                  onCheckQuota={onCheckQuota}
                />
              ) : (
                <div className="grid h-full place-items-center p-6 text-sm text-muted-foreground" data-testid="thread-unselected">
                  {t("Выберите или создайте тред для общения.")}
                </div>
              )}
            </div>
          </div>
        ) : null}

        {tab === "files" ? (
          <SpaceFilesPage
            key={spaceId}
            threads={threads}
            online={online}
            spaceId={spaceId}
            spaceRole={space.role}
            members={space.members}
            targetFile={targetFile}
            indexStatusByKey={indexStatusByKey}
            onReviseWithAgent={
              space.role !== "viewer"
                ? (docPath) => {
                    if (!activeThreadId && threads[0]) setActiveThreadId(threads[0].id);
                    setReviseDoc({ path: docPath, nonce: ++reviseNonceRef.current });
                    setTab("threads");
                  }
                : undefined
            }
          />
        ) : null}
        {tab === "contexts" ? (
          <SpaceContextsPage
            key={spaceId}
            spaceId={spaceId}
            spaceRole={space.role}
            online={online}
            threads={threads}
            spaces={spaces}
            selfUserId={selfUserId}
            focusContextId={focusContextId}
            onContextsChanged={() => setContextsRefreshNonce((n) => n + 1)}
          />
        ) : null}
        {tab === "roster" ? <SpaceRosterPage spaceId={spaceId} agents={space.agents} connections={space.connections} /> : null}
        {tab === "members" ? <SpaceMembersPage directAction={directAction} key={spaceId} focusUserId={focusUserId} spaceId={spaceId} role={space.role} members={space.members} onUpdated={setSpace} /> : null}
      </div>
    </div>
  );
}
