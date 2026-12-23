"use client";

import { EmojiPicker } from "./ui/mascot-emoji";
import { Noli } from "@/components/ui/noli";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, AtSign, Bot, Check, CheckCheck, Clock, ListChecks, Paperclip, RotateCw, ShieldCheck, Square, X } from "lucide-react";
import { contextIndexKey } from "../../src/shared/context";
import { displaySpaceMemberName, resolveSpaceMember, spaceStreamKey } from "../../src/shared/spaces";
import {
  api,
  type ArtifactDocMeta,
  type ArtifactPageMeta,
  type AttachmentEvent,
  type CitationRef,
  type ContextLevel,
  type DialogState,
  type IndexStatus,
  type PreviewAnchor,
  type QuotaExceededDetail,
  type SpaceAgentView,
  type SpaceMemberView,
  type SpaceRole,
  type SpaceSummary,
  type ThreadReaderView,
  type ThreadSummary,
} from "@/lib/api";
import { useI18n, useT } from "@/lib/i18n";
import { editReferences, encodeReferences, referenceIndex, ReferenceText, useReferencePicker, type DraftReference, type Reference } from "./thread-references";
import { CitationList, DbCitationNotice, Markdown } from "@/lib/markdown";
import { useSmoothScroll } from "@/lib/smooth-scroll";
import { cn, isDocxPath, isImagePath, isPdfPath, isTabularPath } from "@/lib/utils";
import {
  HistoricalContextView,
  useMessageFocus,
  type HistoricalContextState,
  type MessageFocusTarget,
} from "@/components/historical-context";
import { ContextBar } from "@/components/context-bar";
import { FilePreviewPane, isTextPreviewablePath } from "@/components/markdown-preview";
import { usePageBuildPreview } from "@/components/page-build-pane";
import { PageProgressCard } from "@/components/page-progress-card";
import { QuotaExceededCard, QuotaLockBanner } from "@/components/quota-exceeded-banner";
import { ArtifactCard, AttachmentChip, extractTransferFiles, SentAttachments, useFileDrop, useSpaceFileActions } from "@/components/space-files";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";
import { groupDialogItems, ToolActivityLine } from "@/components/tool-activity";
import { OrchestratorAvatar, UserAvatar } from "@/components/user-avatar";

const FINAL = new Set(["completed", "failed", "cancelled", "expired"]);
const ORCHESTRATOR_AGENT_ID = "harness";
const CTRL_HOLD_MS = 350;

type TargetAgent = {
  readonly id: string;
  readonly title: string;
  readonly isOrchestrator?: boolean;
};

type CtrlPickerOption = {
  readonly id: string | null;
  readonly title: string;
  readonly subtitle: string;
  readonly isOrchestrator?: boolean;
};

function roleBadge(role: SpaceRole | undefined, t: ReturnType<typeof useT>): string | null {
  if (role === "owner") return t("Владелец");
  if (role === "editor") return t("Редактор");
  if (role === "viewer") return t("Наблюдатель");
  return null;
}

function formatMsgTime(iso: string | undefined, locale: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
}

function displayThreadTaskTitle(title: string, members: readonly SpaceMemberView[] | undefined, t: ReturnType<typeof useT>): string {
  const withNames = title
    .replace(/\[(user:\d+)\]/g, (_m, ref: string) => `[${displaySpaceMemberName(members, ref, undefined, ref)}]`)
    .replace(/\[harness\]/g, `[${t("Оркестратор")}]`);
  if (!withNames.startsWith("Контекст переписки в треде:")) return withNames;
  const reqIdx = withNames.indexOf("\n\nТекущий запрос (");
  if (reqIdx >= 0) {
    const bodyAt = withNames.indexOf("):\n", reqIdx);
    if (bodyAt >= 0) {
      const rest = withNames.slice(bodyAt + 3).trim();
      if (rest) return rest;
    }
  }
  return withNames.replace(/^Контекст переписки в треде:\s*/, "");
}

function taskStatusLabel(status: string, t: ReturnType<typeof useT>): string {
  switch (status) {
    case "running":
      return t("Выполняется");
    case "waiting_approval":
      return t("Ждёт согласования");
    case "completed":
      return t("Завершена");
    case "failed":
      return t("Ошибка");
    case "cancelled":
      return t("Отменена");
    case "expired":
      return t("Истекла");
    case "paused":
      return t("Приостановлена");
    default:
      return status;
  }
}

/** Multi-user space thread feed, @agent mentions, and role restrictions for viewer. */
export function SpaceThreadView({
  spaceId,
  spaceTitle,
  threadId,
  threadTitle,
  threadTitleText,
  spaceRole,
  selfUserId,
  latestSeq,
  lastReadSeq,
  otherReadWatermark,
  unreadMentions = 0,
  onMarkedRead,
  members,
  spaces,
  threads,
  onOpenReference,
  agents,
  dialog,
  attachments,
  online,
  focusTarget,
  reviseDoc,
  threadLoaded = false,
  onRemoveAttachment,
  onSent,
  indexStatusByKey,
  onNavigateCitation,
  onOpenContextsTab,
  contextsRefreshNonce = 0,
  onContextsChanged,
  quotaBlockedBy = null,
  quotaChecking = false,
  onCheckQuota,
}: {
  spaceId: string;
  spaceTitle?: string;
  threadId: string;
  threadTitle: ReactNode;
  threadTitleText?: string;
  spaceRole: SpaceRole;
  selfUserId?: string;
  latestSeq?: number;
  lastReadSeq?: number;
  otherReadWatermark?: number;
  unreadMentions?: number;
  onMarkedRead?: (seq: number) => void;
  members?: readonly SpaceMemberView[];
  spaces?: readonly SpaceSummary[];
  threads?: readonly ThreadSummary[];
  onOpenReference?: (ref: Reference) => void;
  agents: readonly SpaceAgentView[];
  dialog: DialogState;
  attachments: readonly AttachmentEvent[];
  online: boolean;
  focusTarget?: MessageFocusTarget | null;
  reviseDoc?: { readonly path: string; readonly nonce: number } | null;
  threadLoaded?: boolean;
  onRemoveAttachment: (id: string) => void;
  onSent: (streamKey: string) => void;
  indexStatusByKey?: Readonly<Record<string, IndexStatus>>;
  onNavigateCitation?: (citation: CitationRef) => void;
  onOpenContextsTab?: (contextId?: string) => void;
  contextsRefreshNonce?: number;
  onContextsChanged?: () => void;
  quotaBlockedBy?: QuotaExceededDetail | null;
  quotaChecking?: boolean;
  onCheckQuota?: () => void;
}) {
  const { t, locale } = useI18n();
  const streamKey = spaceStreamKey(spaceId, threadId);
  const isViewer = spaceRole === "viewer";
  // The reply is the outcome of a thread run. Keep its bookkeeping out of the conversation,
  // including when a snapshot appends old tasks after all the messages.
  const feedItems = useMemo(() => dialog.items.filter((item) => {
    if (item.kind !== "task") return true;
    const task = dialog.tasks[item.id];
    return task && !(task.kind === "agent_run" && task.status === "completed");
  }), [dialog.items, dialog.tasks]);
  const threadAttachments = attachments.filter((a) => a.streamKey === streamKey);
  const uploading = threadAttachments.some((a) => a.state === "uploading");
  const ready = threadAttachments.flatMap((a) => (a.state === "ready" && a.path ? [a.path] : []));

  // Both navigation modes switch threads in place. Keep the draft and its recipient together.
  const [drafts, setDrafts] = useState<Record<string, { text: string; refs?: DraftReference[]; targetAgent: TargetAgent | null }>>({});
  const { text = "", refs = [], targetAgent = null } = drafts[streamKey] ?? {};
  const setText = (value: string, caret = value.length, added?: DraftReference) => {
    const next = editReferences(text, value, refs, caret);
    setDrafts((prev) => ({ ...prev, [streamKey]: { text: value, targetAgent, refs: added ? [...next, added] : next } }));
  };
  const setTargetAgent = (agent: TargetAgent | null) => setDrafts((prev) => ({ ...prev, [streamKey]: { text, refs, targetAgent: agent } }));
  const [fileMsg, setFileMsg] = useState<string | null>(null);
  const [dbCitationNotice, setDbCitationNotice] = useState<CitationRef | null>(null);
  const [ctrlPickerOpen, setCtrlPickerOpen] = useState(false);
  const [ctrlPickerIndex, setCtrlPickerIndex] = useState(0);
  const [previewTarget, setPreviewTarget] = useState<{
    path: string;
    spaceId?: string;
    sourceScope?: string;
    versionId?: string;
    page?: ArtifactPageMeta;
    doc?: ArtifactDocMeta;
    anchor?: PreviewAnchor;
    verified?: boolean;
    contextLevel?: ContextLevel;
    departmentName?: string;
    expiresAt?: string;
    expired?: boolean;
  } | null>(null);
  const lastReviseNonceRef = useRef<number | null>(null);
  const build = usePageBuildPreview(dialog.items);
  const inspectBuild = (runId: string) => {
    setPreviewTarget(null);
    build.open(runId);
  };
  const [initialReadFloor, setInitialReadFloor] = useState<number | null>(null);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [belowUnread, setBelowUnread] = useState(0);
  const [readersState, setReadersState] = useState<{ seq: number; loading: boolean; list: readonly ThreadReaderView[] } | null>(null);
  const [historical, setHistorical] = useState<{ state: HistoricalContextState; nonce: number } | null>(null);
  const historyNonceRef = useRef(0);
  const fetchedFocusNonceRef = useRef<number | null>(null);
  const files = useSpaceFileActions(setFileMsg, spaceId);
  const canAttach = !isViewer && online;
  const { dragging, dropHandlers, attachDroppedFiles, resetDragging } = useFileDrop({
    enabled: canAttach,
    target: { spaceId, streamKey, originThreadId: threadId },
    onError: setFileMsg,
    t,
  });
  const openAttachment = (path: string) =>
    isTextPreviewablePath(path) || isDocxPath(path) || isPdfPath(path) || isImagePath(path) || isTabularPath(path)
      ? setPreviewTarget({ path })
      : files.open(path);
  useEffect(() => {
    setDbCitationNotice(null);
  }, [spaceId, threadId]);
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
      const currentScope = `shared:${spaceId}`;
      const isCrossScope = Boolean(c.scope && c.scope !== currentScope);
      const sourceScope = isCrossScope || c.versionId || c.contextId ? c.scope : undefined;
      const targetSpaceId = sourceScope
        ? spaceId
        : (c.spaceId ?? (c.scope.startsWith("shared:") ? c.scope.slice("shared:".length) : spaceId));
      setPreviewTarget({
        path: targetPath,
        spaceId: targetSpaceId,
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
    [onNavigateCitation, spaceId],
  );
  const end = useRef<HTMLDivElement>(null);
  const dividerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const pos = pendingCaret.current;
    if (pos === null) return;
    pendingCaret.current = null;
    inputRef.current?.focus();
    inputRef.current?.setSelectionRange(pos, pos);
  }, [text]);
  const ctrlDownRef = useRef(false);
  const ctrlComboUsedRef = useRef(false);
  const ctrlHoldTriggeredRef = useRef(false);
  const ctrlHoldTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isNearBottomRef = useRef(true);
  const didInitialScrollRef = useRef(false);
  const prevLenRef = useRef(0);
  const lastSentSeqRef = useRef(0);
  const seenSeqRef = useRef(0);
  const markTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const markStartRef = useRef<number | null>(null);
  const onMarkedReadRef = useRef(onMarkedRead);
  onMarkedReadRef.current = onMarkedRead;
  const effectiveLastRead = Math.max(lastReadSeq ?? 0, dialog.lastReadSeq ?? 0);
  const effectiveOtherWatermark = Math.max(otherReadWatermark ?? 0, dialog.otherReadWatermark ?? 0);
  const maxItemSeq = dialog.items.reduce((acc, it) => {
    const seq = it.kind === "user" || it.kind === "assistant" ? (it.seq ?? 0) : 0;
    return seq > acc ? seq : acc;
  }, 0);
  const targetReadSeq = dialog.items.length > 0 ? Math.max(maxItemSeq, latestSeq ?? 0) : maxItemSeq;

  const flushMarkRead = useCallback(
    (seq: number) => {
      if (markTimerRef.current !== undefined) {
        clearTimeout(markTimerRef.current);
        markTimerRef.current = undefined;
      }
      markStartRef.current = null;
      if (seq <= Math.max(effectiveLastRead, lastSentSeqRef.current)) return;
      lastSentSeqRef.current = seq;
      void api()?.markThreadRead?.({ spaceId, threadId, seq });
      onMarkedReadRef.current?.(seq);
    },
    [effectiveLastRead, spaceId, threadId],
  );
  const flushMarkReadRef = useRef(flushMarkRead);
  flushMarkReadRef.current = flushMarkRead;

  const { ref: scroller, lenis } = useSmoothScroll<HTMLDivElement>();
  const openLink = (url: string) => void api()?.openLink(url);
  const { highlightedMessageId, hasActiveFocus } = useMessageFocus(
    scroller,
    historical ? null : focusTarget,
    dialog.items.length,
    lenis,
  );

  const openReadersPopover = (seq: number) => {
    if (readersState?.seq === seq) {
      setReadersState(null);
      return;
    }
    setReadersState({ seq, loading: true, list: [] });
    void api()
      ?.listThreadReaders?.({ spaceId, threadId, seq })
      .then((res) => {
        setReadersState((curr) =>
          curr?.seq === seq ? { seq, loading: false, list: res?.ok ? res.value : [] } : curr,
        );
      });
  };

  const clearCtrlHoldTimer = useCallback(() => {
    if (ctrlHoldTimerRef.current !== undefined) {
      clearTimeout(ctrlHoldTimerRef.current);
      ctrlHoldTimerRef.current = undefined;
    }
  }, []);

  const resetCtrlState = useCallback(() => {
    clearCtrlHoldTimer();
    ctrlDownRef.current = false;
    ctrlComboUsedRef.current = false;
    ctrlHoldTriggeredRef.current = false;
  }, [clearCtrlHoldTimer]);

  useEffect(() => {
    clearCtrlHoldTimer();
    if (markTimerRef.current !== undefined) {
      clearTimeout(markTimerRef.current);
      markTimerRef.current = undefined;
    }
    markStartRef.current = null;
    if (seenSeqRef.current > lastSentSeqRef.current) {
      flushMarkReadRef.current(seenSeqRef.current);
    }
    lastSentSeqRef.current = 0;
    seenSeqRef.current = 0;
    didInitialScrollRef.current = false;
    prevLenRef.current = 0;
    isNearBottomRef.current = true;
    setIsNearBottom(true);
    setBelowUnread(0);
    setInitialReadFloor(null);
    setReadersState(null);
    ctrlDownRef.current = false;
    ctrlComboUsedRef.current = false;
    ctrlHoldTriggeredRef.current = false;
    setCtrlPickerOpen(false);
    setCtrlPickerIndex(0);
    setPreviewTarget(null);
    setFileMsg(null);
    setHistorical(null);
    fetchedFocusNonceRef.current = null;
    resetDragging();
  }, [resetDragging, spaceId, threadId]);

  // Fallback to `search.context` when a targeted thread message is outside the last 1,000 messages.
  useEffect(() => {
    if (!focusTarget) return;
    const inLive = dialog.items.some((it) => (it.kind === "user" || it.kind === "assistant") && it.id === focusTarget.messageId);
    if (inLive) {
      fetchedFocusNonceRef.current = focusTarget.nonce;
      setHistorical(null);
      return;
    }
    if (fetchedFocusNonceRef.current === focusTarget.nonce) return;

    const loadContext = () => {
      if (fetchedFocusNonceRef.current === focusTarget.nonce) return;
      fetchedFocusNonceRef.current = focusTarget.nonce;
      void api()
        ?.getSearchContext?.({
          scope: "space",
          spaceId,
          threadId,
          messageId: focusTarget.messageId,
          ...(focusTarget.seq !== undefined ? { seq: focusTarget.seq } : {}),
          radius: 25,
        })
        .then((res) => {
          if (res?.ok && fetchedFocusNonceRef.current === focusTarget.nonce) {
            setHistorical({
              state: {
                context: res.value,
                reason: "old",
                ...(typeof threadTitle === "string" ? { title: threadTitle } : {}),
              },
              nonce: ++historyNonceRef.current,
            });
          }
        });
    };

    if (dialog.items.length > 0) {
      loadContext();
      return;
    }
    if (!threadLoaded) return;
    const timer = setTimeout(loadContext, 250);
    return () => clearTimeout(timer);
  }, [dialog.items, focusTarget, spaceId, threadId, threadLoaded, threadTitle]);

  useEffect(() => {
    if (initialReadFloor !== null || dialog.items.length === 0 || targetReadSeq === 0) return;
    if (effectiveLastRead < targetReadSeq) {
      setInitialReadFloor(effectiveLastRead);
    }
  }, [dialog.items.length, effectiveLastRead, initialReadFloor, targetReadSeq]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => {
      const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
      const near = el.scrollHeight <= el.clientHeight || gap <= 64;
      isNearBottomRef.current = near;
      setIsNearBottom(near);
      if (near) setBelowUnread(0);
    };
    onScroll();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [scroller, spaceId, threadId]);

  useEffect(() => {
    const len = dialog.items.length;
    if (len === 0) {
      prevLenRef.current = 0;
      return;
    }
    const added = len - prevLenRef.current;
    prevLenRef.current = len;
    if (!didInitialScrollRef.current) {
      didInitialScrollRef.current = true;
      if (hasActiveFocus || historical) return;
      if (dividerRef.current) {
        void dividerRef.current.scrollIntoView?.({ block: "center" });
        return;
      }
      if (lenis.current && end.current) lenis.current.scrollTo(end.current, { offset: 0, duration: 0.3 });
      else void end.current?.scrollIntoView?.({ block: "end" });
      return;
    }
    if (added > 0 && !hasActiveFocus && !historical) {
      if (isNearBottomRef.current) {
        if (lenis.current && end.current) lenis.current.scrollTo(end.current, { offset: 0, duration: 0.5 });
        else void end.current?.scrollIntoView?.({ block: "end" });
      } else {
        const messages = dialog.items.slice(-added).filter((item) => item.kind === "user" || item.kind === "assistant");
        if (messages.length) setBelowUnread((n) => n + messages.length);
      }
    }
  }, [dialog.items, dialog.items.length, hasActiveFocus, historical, lenis, initialReadFloor]);

  useEffect(() => {
    const isWindowActive = () =>
      typeof document === "undefined" ||
      (document.visibilityState === "visible" && (typeof document.hasFocus !== "function" || document.hasFocus()));

    const evaluateRead = () => {
      if (!online || targetReadSeq <= Math.max(effectiveLastRead, lastSentSeqRef.current)) return;
      if (!isWindowActive() || !isNearBottomRef.current) return;
      seenSeqRef.current = Math.max(seenSeqRef.current, targetReadSeq);
      const now = Date.now();
      markStartRef.current ??= now;
      if (now - markStartRef.current >= 1500) {
        flushMarkRead(targetReadSeq);
        return;
      }
      if (markTimerRef.current !== undefined) clearTimeout(markTimerRef.current);
      markTimerRef.current = setTimeout(() => {
        if (online && isWindowActive() && isNearBottomRef.current) {
          flushMarkRead(seenSeqRef.current || targetReadSeq);
        }
      }, 400);
    };

    const onBlur = () => {
      if (markTimerRef.current !== undefined) {
        clearTimeout(markTimerRef.current);
        markTimerRef.current = undefined;
      }
      if (seenSeqRef.current > lastSentSeqRef.current) {
        flushMarkRead(seenSeqRef.current);
      }
    };

    evaluateRead();
    window.addEventListener("focus", evaluateRead);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", evaluateRead);
    const el = scroller.current;
    el?.addEventListener("scroll", evaluateRead, { passive: true });
    return () => {
      window.removeEventListener("focus", evaluateRead);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", evaluateRead);
      el?.removeEventListener("scroll", evaluateRead);
    };
  }, [effectiveLastRead, flushMarkRead, isNearBottom, online, scroller, targetReadSeq]);

  useEffect(() => {
    window.addEventListener("blur", resetCtrlState);
    return () => {
      window.removeEventListener("blur", resetCtrlState);
      resetCtrlState();
    };
  }, [resetCtrlState]);

  const activeAgents = agents.filter((a) => a.status === "active");
  const activeIds = new Set(activeAgents.map((a) => a.agentId));
  const message = encodeReferences(text, refs);
  const hasExplicitAgentMention = Array.from(message.matchAll(/(?:^|\s)@([a-zA-Z0-9_.:-]+)/g)).some((m) =>
    Boolean(m[1] && (activeIds.has(m[1]) || m[1] === ORCHESTRATOR_AGENT_ID)),
  );
  const isAgentMode = targetAgent !== null || hasExplicitAgentMention;
  const pickerOptions: CtrlPickerOption[] = [
    { id: ORCHESTRATOR_AGENT_ID, title: t("Оркестратор"), subtitle: t("Общий агент треда"), isOrchestrator: true },
    ...activeAgents.map((a) => ({ id: a.agentId, title: a.title, subtitle: `@${a.agentId}` })),
    ...(targetAgent !== null ? [{ id: null, title: t("Обычное сообщение"), subtitle: t("Коллегам в треде") }] : []),
  ];

  const selectCtrlOption = (opt: CtrlPickerOption) => {
    if (opt.id === null) {
      setTargetAgent(null);
    } else {
      setTargetAgent({ id: opt.id, title: opt.title, ...(opt.isOrchestrator ? { isOrchestrator: true } : {}) });
    }
    setCtrlPickerOpen(false);
    inputRef.current?.focus();
  };

  const references = useMemo(() => referenceIndex(agents, members ?? [], threads ?? [], spaces ?? []), [agents, members, threads, spaces]);
  const picker = useReferencePicker(references, text, spaceId, threadId, (start, end, label, token) => {
    const next = text.slice(0, start) + label + " " + text.slice(end);
    const caret = start + label.length + 1;
    setText(next, caret, token ? { start, end: caret - 1, token } : undefined);
    pendingCaret.current = caret;
  });

  const handleReviseWithAgent = useCallback(
    (docPath: string) => {
      if (isViewer) return;
      const prompt = t("Доработай документ {path}: ", { path: docPath });
      setDrafts((prev) => {
        const curr = prev[streamKey] ?? { text: "", targetAgent: null };
        const nextText = curr.text.includes(docPath) ? curr.text : `${curr.text ? `${curr.text}\n` : ""}${prompt}`;
        return { ...prev, [streamKey]: { ...curr, text: nextText } };
      });
      inputRef.current?.focus();
    },
    [isViewer, streamKey, t],
  );

  useEffect(() => {
    if (!reviseDoc || isViewer || lastReviseNonceRef.current === reviseDoc.nonce) return;
    lastReviseNonceRef.current = reviseDoc.nonce;
    setPreviewTarget({ path: reviseDoc.path });
    handleReviseWithAgent(reviseDoc.path);
  }, [handleReviseWithAgent, isViewer, reviseDoc]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (isViewer || uploading || Boolean(quotaBlockedBy)) return;
    const v = message.trim() || (ready.length > 0 ? t("Посмотри приложенные файлы.") : "");
    if (!v) return;
    const foundMentions: string[] = targetAgent ? [`agent:${targetAgent.id}`] : [];
    for (const m of v.matchAll(/(?:^|\s)@([a-zA-Z0-9_.:-]+)/g)) {
      const id = m[1]?.replace(/[.:]+$/, "");
      if (!id) continue;
      if (activeIds.has(id) || id === ORCHESTRATOR_AGENT_ID) {
        const mention = `agent:${id}`;
        if (!foundMentions.includes(mention)) foundMentions.push(mention);
      } else if (id.startsWith("user:")) {
        if (!foundMentions.includes(id)) foundMentions.push(id);
      }
    }
    picker.update(null);
    setText("");
    void api()?.sendMessage(
      v,
      ready.length > 0 ? ready : undefined,
      foundMentions.length > 0 ? { spaceId, threadId, mentions: foundMentions } : { spaceId, threadId },
    );
    if (threadAttachments.length > 0) onSent(streamKey);
  };

  return (
    <div className="preview-split relative flex h-full min-h-0 overflow-clip rtl:flex-row-reverse" data-testid="space-thread">
      <div className="chat-pane relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden" data-testid="space-thread-main" {...dropHandlers}>
      {dragging && canAttach ? (
        <div
          data-testid="thread-drop-overlay"
          className="pointer-events-none absolute inset-3 z-20 grid place-items-center rounded-2xl border-2 border-dashed border-sky-400/70 bg-background/80 backdrop-blur-[1px]"
        >
          <div className="flex items-center gap-2 rounded-full border border-sky-400/50 bg-card px-4 py-2 text-sm font-medium text-foreground shadow-lg">
            <Paperclip className="h-4 w-4 text-info" />
            <span>{t("Перетащите файлы сюда, чтобы приложить")}</span>
          </div>
        </div>
      ) : null}
      <div className="border-b border-border px-6 py-3">
        <h2 className="truncate text-sm font-medium" data-testid="thread-title">
          {threadTitle}
        </h2>
      </div>
      {historical ? (
        <HistoricalContextView
          state={historical.state}
          members={members}
          openLink={openLink}
          onOpenCitation={handleOpenCitation}
          onReturn={() => setHistorical(null)}
          focusNonce={historical.nonce}
        />
      ) : (
      <>
      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto" data-testid="space-thread-feed">
        {feedItems.length === 0 ? (
          <div className="grid min-h-full place-items-center px-6 py-8 text-center text-sm text-muted-foreground" data-testid="space-thread-empty">
            {isViewer || !online || quotaBlockedBy ? (
              t("В этом треде пока нет сообщений.")
            ) : (
              <div>
                <Noli pose="team" className="mb-4" />
                <p className="mb-2 text-xl font-semibold text-foreground">{t("Кто начнёт?")}</p>
                {agents.some((agent) => agent.status === "active")
                  ? t("Напишите коллегам или упомяните агента через @.")
                  : t("Напишите первое сообщение коллегам.")}
              </div>
            )}
          </div>
        ) : (
          <div className="chat-column mx-auto w-full max-w-chat space-y-4 px-6 py-6" data-testid="thread-column">
            {(() => {
              const firstUnreadTarget =
                initialReadFloor !== null
                  ? dialog.items.find(
                      (x) => (x.kind === "user" || x.kind === "assistant") && x.seq !== undefined && x.seq > initialReadFloor,
                    )
                  : undefined;
              return groupDialogItems(feedItems).map((entry) => {
                if (entry.kind === "tool-group") {
                  return <ToolActivityLine key={`tg-${entry.id}`} tools={entry.tools} testId="thread-tool" className="ms-11" />;
                }
                const it = entry.item;
                const divider =
                  it === firstUnreadTarget ? (
                    <div
                      key={`unread-div-${initialReadFloor}`}
                      ref={dividerRef}
                      data-testid="unread-divider"
                      className="my-2 flex items-center gap-3 text-xs font-medium text-info"
                    >
                      <span className="h-px flex-1 bg-sky-500/35" />
                      <span>{t("Непрочитанные сообщения")}</span>
                      <span className="h-px flex-1 bg-sky-500/35" />
                    </div>
                  ) : null;

                let node: ReactNode = null;
                switch (it.kind) {
                case "user": {
                  const member = resolveSpaceMember(members, it.author?.id);
                  const authorName = displaySpaceMemberName(members, it.author?.id, it.author?.name, t("Участник"));
                  const rLabel = roleBadge(it.author?.role ?? member?.role, t);
                  const isOwn = Boolean(selfUserId && it.author?.id === selfUserId);
                  const isRead = Boolean(it.seq && it.seq <= effectiveOtherWatermark);
                  const msgTime = formatMsgTime(it.ts, locale);
                  const highlighted = highlightedMessageId === it.id;
                  node = (
                    <div
                      data-message-id={it.id}
                      data-search-highlighted={highlighted ? "true" : undefined}
                      className={cn(
                        "anim-rise flex items-start justify-start gap-3 rounded-2xl transition-all duration-300",
                        highlighted && "bg-amber-400/15 p-1 ring-2 ring-amber-400/70",
                      )}
                      data-testid="thread-msg-user"
                      data-status={it.status}
                    >
                      <UserAvatar
                        name={authorName}
                        email={member?.email}
                        avatarUrl={member?.avatarUrl}
                        seed={it.author?.id ?? authorName}
                        size="lg"
                        className="mt-0.5"
                      />
                      <div className={cn("relative min-w-0 max-w-[85%] rounded-2xl border border-border bg-card px-4 py-2.5 text-[17px] [overflow-wrap:anywhere]", isOwn && "light:bg-secondary")}>
                        <div className="mb-1 flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-medium text-foreground" data-testid="msg-author">
                            {authorName}
                          </span>
                          {rLabel ? (
                            <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] text-muted-foreground" data-testid="msg-author-role">
                              {rLabel}
                            </span>
                          ) : null}
                          {msgTime ? <span className="ms-auto text-[11px] text-muted-foreground">{msgTime}</span> : null}
                          {isOwn && it.status === "sending" ? (
                            <span className="inline-flex items-center text-muted-foreground" data-testid="msg-status-sending" title={t("Отправка…")}>
                              <Clock className="h-3 w-3" />
                            </span>
                          ) : isOwn && it.status === "sent" && isRead && it.seq ? (
                            <button
                              type="button"
                              data-testid="msg-status-read"
                              title={t("Просмотрено")}
                              aria-label={t("Просмотрено")}
                              onClick={() => openReadersPopover(it.seq!)}
                              className="inline-flex items-center text-info transition-colors hover:text-info"
                            >
                              <CheckCheck className="h-3.5 w-3.5" />
                            </button>
                          ) : isOwn && it.status === "sent" ? (
                            <span className="inline-flex items-center text-muted-foreground" data-testid="msg-status-sent" title={t("Отправлено")}>
                              <Check className="h-3.5 w-3.5" />
                            </span>
                          ) : null}
                        </div>
                        <p className="leading-relaxed whitespace-pre-wrap">
                          <ReferenceText text={it.text} index={references} onOpen={onOpenReference} />
                        </p>
                        {it.attachments?.length ? <SentAttachments paths={it.attachments} onOpen={openAttachment} /> : null}
                        {it.seq && readersState?.seq === it.seq ? (
                          <div
                            data-testid="readers-popover"
                            className="mt-2 rounded-xl border border-border bg-background/95 p-2 text-xs shadow-lg"
                          >
                            <div className="mb-1 flex items-center justify-between gap-2 font-medium text-muted-foreground">
                              <span>{t("Просмотрено")}</span>
                              <button type="button" onClick={() => setReadersState(null)} aria-label={t("Закрыть")} className="hover:text-foreground">
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                            {readersState.loading ? (
                              <p className="text-muted-foreground">{t("Загрузка…")}</p>
                            ) : readersState.list.length === 0 ? (
                              <p className="text-muted-foreground">{t("Пока никто не прочитал")}</p>
                            ) : (
                              <ul className="space-y-1">
                                {readersState.list.map((r) => {
                                  const rm = resolveSpaceMember(members, r.userId);
                                  return (
                                    <li key={r.userId} className="flex items-center justify-between gap-3">
                                      <span className="truncate">{rm?.name ?? r.userId}</span>
                                      <span className="shrink-0 text-[11px] text-muted-foreground">{formatMsgTime(r.readAt, locale)}</span>
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                          </div>
                        ) : null}
                        {it.status === "sending" ? <p className="mt-1 text-xs text-muted-foreground">{t("Отправка…")}</p> : null}
                        {it.status === "failed" && !isViewer ? (
                          <p className="mt-1 flex items-center gap-1 text-xs text-danger">
                            {t("Не отправлено.")}
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 underline"
                              data-testid="thread-retry"
                              onClick={() => void api()?.retryMessage(it.id, streamKey)}
                            >
                              <RotateCw className="h-3 w-3" /> {t("Повторить")}
                            </button>
                          </p>
                        ) : null}
                      </div>
                    </div>
                  );
                  break;
                }
                case "assistant": {
                  const isOrchestrator = !it.author?.id || it.author.id === ORCHESTRATOR_AGENT_ID;
                  const highlighted = highlightedMessageId === it.id;
                  node = (
                    <div
                      data-message-id={it.id}
                      data-search-highlighted={highlighted ? "true" : undefined}
                      className={cn(
                        "anim-rise flex items-start gap-3 rounded-2xl transition-all duration-300",
                        highlighted && "bg-amber-400/15 p-1 ring-2 ring-amber-400/70",
                      )}
                      data-testid="thread-msg-agent"
                      data-final={String(it.final)}
                    >
                      {isOrchestrator ? (
                        <OrchestratorAvatar size="lg" spin={!it.final} className="mt-0.5" />
                      ) : (
                        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent text-brand">
                          {it.final ? <Bot className="h-4 w-4" /> : <SpiralMark spin className="h-4 w-4" />}
                        </span>
                      )}
                      <div className="min-w-0 flex-1 rounded-2xl border border-border bg-card/50 px-4 py-3 text-[17px] leading-relaxed">
                        <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="font-medium text-foreground light:font-semibold light:text-brand" data-testid="agent-author">
                            {it.author?.id === ORCHESTRATOR_AGENT_ID && (!it.author.name || it.author.name === ORCHESTRATOR_AGENT_ID)
                              ? t("Оркестратор")
                              : (it.author?.name ?? t("Агент"))}
                          </span>
                          {it.author?.agentVersion ? (
                            <span className="rounded-full bg-accent px-2 py-0.5 font-mono text-[11px]" data-testid="agent-version">
                              v{it.author.agentVersion}
                            </span>
                          ) : null}
                          {it.ts ? <span className="ms-auto text-[11px]">{formatMsgTime(it.ts, locale)}</span> : null}
                        </div>
                        <Markdown text={it.text} openLink={openLink} citations={it.citations} onOpenCitation={handleOpenCitation} />
                        <CitationList citations={it.citations} onOpenCitation={handleOpenCitation} />
                      </div>
                    </div>
                  );
                  break;
                }
                case "tool":
                  if (it.artifact && it.outcome === "ok") {
                    const path = it.artifact.path;
                    const page = it.artifact.page;
                    const doc = it.artifact.doc;
                    node = (
                      <ArtifactCard
                        title={it.artifact.title}
                        mediaType={it.artifact.mediaType}
                        path={path}
                        page={page}
                        doc={doc}
                        indexStatus={indexStatusByKey?.[contextIndexKey(path, spaceId)]}
                        onOpen={() => setPreviewTarget({ path, page, doc })}
                        onSave={() => files.save(path)}
                      />
                    );
                  }
                  break;
                case "page_progress":
                  node = <PageProgressCard item={it} onInspect={() => inspectBuild(it.runId)} spaceId={spaceId} className="ms-11" />;
                  break;
                case "quota_exceeded":
                  node = (
                    <QuotaExceededCard
                      quota={it.quota}
                      onCheckStatus={onCheckQuota}
                      checking={quotaChecking}
                      className="ms-11"
                    />
                  );
                  break;
                case "task": {
                  const k = dialog.tasks[it.id];
                  if (!k) break;
                  const done = FINAL.has(k.status);
                  if (k.kind === "agent_run" && !done) {
                    const title = displayThreadTaskTitle(k.title, members, t);
                    node = (
                      <div className="ms-11 flex items-center gap-2 text-sm text-muted-foreground" data-testid="thread-task" data-status={k.status}>
                        <SpiralMark spin={k.status === "running"} className="size-4 shrink-0 text-brand" />
                        <span role="status">{taskStatusLabel(k.status, t)}</span>
                        {!isViewer && (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs hover:bg-accent hover:text-foreground"
                            data-testid="thread-task-cancel"
                            title={title}
                            aria-label={`${t("Остановить")} — ${title}`}
                            onClick={() => void api()?.cancelTask(k.taskId)}
                          >
                            <Square className="size-3" /> {t("Остановить")}
                          </button>
                        )}
                      </div>
                    );
                    break;
                  }
                  node = (
                    <div className="chat-card anim-rise ms-11 flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-sm" data-testid="thread-task" data-status={k.status}>
                      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent">
                        {done ? <ListChecks className="h-4 w-4 text-muted-foreground" /> : <SpiralMark spin className="h-4 w-4" />}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate font-medium">{displayThreadTaskTitle(k.title, members, t)}</p>
                        <p className="text-xs text-muted-foreground">{taskStatusLabel(k.status, t)}</p>
                      </div>
                      {!done && !isViewer ? (
                        <Button variant="outline" className="ms-auto" data-testid="thread-task-cancel" onClick={() => void api()?.cancelTask(k.taskId)}>
                          <Square className="h-3 w-3" /> {t("Остановить")}
                        </Button>
                      ) : null}
                    </div>
                  );
                  break;
                }
                case "approval": {
                  const a = dialog.approvals[it.id];
                  if (!a) break;
                  node = (
                    <div
                      className={cn(
                        "chat-card anim-rise ms-11 flex items-center gap-3 rounded-2xl border px-4 py-3 text-sm",
                        a.outcome === undefined ? "border-foreground/40 bg-foreground/[0.06]" : "border-border bg-card",
                      )}
                      data-testid="thread-approval"
                      data-outcome={a.outcome ?? "pending"}
                    >
                      <ShieldCheck className={cn("h-4 w-4 shrink-0", a.outcome === undefined ? "text-brand" : "text-muted-foreground")} />
                      <span>
                        {t("Нужно согласование:")} <span className="font-mono">{a.tool}</span>
                      </span>
                      {a.outcome === undefined ? (
                        !isViewer ? (
                          <Button className="ms-auto" data-testid="thread-approval-open" onClick={() => void api()?.openApproval(a.requestId)}>
                            {t("Рассмотреть")}
                          </Button>
                        ) : (
                          <span className="ms-auto text-xs text-muted-foreground">{t("Ожидает решения")}</span>
                        )
                      ) : (
                        <span className="ms-auto text-muted-foreground">
                          {t({ approved: "разрешено", rejected: "отклонено", withdrawn: "снято", expired: "истекло" }[a.outcome])}
                        </span>
                      )}
                    </div>
                  );
                  break;
                }
                }
                return (
                  <Fragment key={`${it.kind}-${it.id}`}>
                    {divider}
                    {node}
                  </Fragment>
                );
              });
            })()}
            <div ref={end} />
          </div>
        )}
        {!isNearBottom && (belowUnread > 0 || unreadMentions > 0) ? (
          <div className="sticky bottom-3 me-4 flex justify-end gap-2">
            {unreadMentions > 0 ? (
              <button
                type="button"
                data-testid="jump-to-mention"
                onClick={() => {
                  if (dividerRef.current) void dividerRef.current.scrollIntoView?.({ block: "center" });
                  else void end.current?.scrollIntoView?.({ block: "end" });
                }}
                className="inline-flex h-8 items-center gap-1 rounded-full border border-sky-400/50 bg-card px-3 text-xs font-medium text-info shadow-lg hover:bg-accent"
              >
                <AtSign className="h-3.5 w-3.5" />
                <span>{unreadMentions}</span>
              </button>
            ) : null}
            <button
              type="button"
              data-testid="jump-to-bottom"
              onClick={() => {
                setBelowUnread(0);
                isNearBottomRef.current = true;
                setIsNearBottom(true);
                if (lenis.current && end.current) lenis.current.scrollTo(end.current, { offset: 0, duration: 0.4 });
                else void end.current?.scrollIntoView?.({ block: "end" });
              }}
              className="inline-flex h-8 items-center gap-1 rounded-full border border-border bg-card px-3 text-xs font-medium text-foreground shadow-lg hover:bg-accent"
            >
              <ArrowDown className="h-3.5 w-3.5" />
              {belowUnread > 0 ? <span>{belowUnread}</span> : null}
            </button>
          </div>
        ) : null}
      </div>

      {dbCitationNotice ? (
        <div className="px-6 pt-2">
          <DbCitationNotice citation={dbCitationNotice} onClose={() => setDbCitationNotice(null)} />
        </div>
      ) : null}

      {isViewer ? (
        <div className="border-t border-border bg-sidebar/50 px-6 py-3">
          <div className="mx-auto w-full max-w-chat">
            <ContextBar
              spaceId={spaceId}
              spaceTitle={spaceTitle}
              threadId={threadId}
              threadTitle={threadTitleText ?? (typeof threadTitle === "string" ? threadTitle : undefined)}
              selfUserId={selfUserId}
              online={online}
              canAttach={false}
              spaces={spaces}
              refreshNonce={contextsRefreshNonce}
              onOpenContextsTab={onOpenContextsTab}
              onOpenFile={(req) =>
                setPreviewTarget({
                  path: req.path,
                  spaceId: req.spaceId ?? spaceId,
                  ...(req.sourceScope && req.sourceScope !== `shared:${spaceId}` ? { sourceScope: req.sourceScope } : {}),
                  ...(req.versionId ? { versionId: req.versionId } : {}),
                  ...(req.verified !== undefined ? { verified: req.verified } : {}),
                  ...(req.contextLevel ? { contextLevel: req.contextLevel } : {}),
                  ...(req.departmentName ? { departmentName: req.departmentName } : {}),
                  ...(req.expiresAt ? { expiresAt: req.expiresAt } : {}),
                  ...(req.expired !== undefined ? { expired: req.expired } : {}),
                })
              }
            />
            <p className="text-xs text-muted-foreground" data-testid="viewer-readonly-notice">
              {t("Режим только чтения: отправка сообщений и запуск агентов недоступны.")}
            </p>
          </div>
        </div>
      ) : (
        <form
          onSubmit={submit}
          className="chat-composer relative mx-auto w-full max-w-chat px-6 pb-5 pt-2"
          data-testid="thread-composer"
        >
          <ContextBar
            spaceId={spaceId}
            spaceTitle={spaceTitle}
            threadId={threadId}
            threadTitle={threadTitleText ?? (typeof threadTitle === "string" ? threadTitle : undefined)}
            selfUserId={selfUserId}
            online={online}
            canAttach={!isViewer}
            spaces={spaces}
            refreshNonce={contextsRefreshNonce}
            onOpenContextsTab={onOpenContextsTab}
            onAttached={onContextsChanged}
            onOpenFile={(req) =>
              setPreviewTarget({
                path: req.path,
                spaceId: req.spaceId ?? spaceId,
                ...(req.sourceScope && req.sourceScope !== `shared:${spaceId}` ? { sourceScope: req.sourceScope } : {}),
                ...(req.versionId ? { versionId: req.versionId } : {}),
                ...(req.verified !== undefined ? { verified: req.verified } : {}),
                ...(req.contextLevel ? { contextLevel: req.contextLevel } : {}),
                ...(req.departmentName ? { departmentName: req.departmentName } : {}),
                ...(req.expiresAt ? { expiresAt: req.expiresAt } : {}),
                ...(req.expired !== undefined ? { expired: req.expired } : {}),
              })
            }
          />
          {ctrlPickerOpen ? (
            <div
              data-testid="ctrl-agent-picker"
              role="listbox"
              aria-label={t("Выбор агента")}
              className="mb-2 max-h-60 overflow-y-auto rounded-2xl border border-sky-400/50 bg-card p-1.5 shadow-lg"
            >
              {pickerOptions.map((opt, idx) => (
                <button
                  key={opt.id ?? "clear"}
                  type="button"
                  role="option"
                  aria-selected={idx === ctrlPickerIndex}
                  data-testid="ctrl-agent-option"
                  data-agent-id={opt.id ?? "none"}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectCtrlOption(opt);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-start text-sm transition-colors",
                    idx === ctrlPickerIndex ? "bg-sky-500/15 text-foreground" : "hover:bg-accent",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {opt.isOrchestrator ? (
                      <OrchestratorAvatar size="xs" />
                    ) : (
                      <Bot className={cn("h-3.5 w-3.5 shrink-0", opt.id === null ? "text-muted-foreground" : "text-info")} />
                    )}
                    <span className="truncate font-medium">{opt.title}</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs text-muted-foreground">{opt.subtitle}</span>
                </button>
              ))}
            </div>
          ) : picker.menu}
          {targetAgent !== null ? (
            <div className="mb-2 flex items-center gap-2" data-testid="agent-target-badge">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/50 bg-sky-500/10 px-2.5 py-0.5 text-xs text-info">
                {targetAgent.isOrchestrator ? <OrchestratorAvatar size="xs" /> : <Bot className="h-3.5 w-3.5 text-info" />}
                <span>
                  {t("Для агента:")} <strong>{targetAgent.title}</strong>
                </span>
                <kbd className="rounded bg-sky-500/20 px-1 py-0.2 font-mono text-[10px] text-info">Ctrl</kbd>
                <button
                  type="button"
                  data-testid="agent-target-clear"
                  aria-label={t("Обычное сообщение")}
                  onClick={() => {
                    setTargetAgent(null);
                    inputRef.current?.focus();
                  }}
                  className="ms-0.5 rounded-full p-0.5 text-info/80 transition-colors hover:bg-sky-400/20 hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            </div>
          ) : null}
          {quotaBlockedBy && onCheckQuota ? (
            <QuotaLockBanner quota={quotaBlockedBy} onCheckStatus={onCheckQuota} checking={quotaChecking} />
          ) : null}
          {fileMsg ? (
            <p className="mb-2 text-xs text-danger" data-testid="thread-file-msg">
              {fileMsg}
            </p>
          ) : null}
          {threadAttachments.length > 0 ? (
            <div className="mb-2 flex flex-wrap gap-1.5" data-testid="thread-attachments">
              {threadAttachments.map((a) => (
                <AttachmentChip
                  key={a.id}
                  a={a}
                  indexStatus={a.path ? indexStatusByKey?.[contextIndexKey(a.path, spaceId)] : undefined}
                  onRemove={() => onRemoveAttachment(a.id)}
                />
              ))}
            </div>
          ) : null}
          <div
            data-testid="thread-composer-box"
            data-agent-mode={isAgentMode ? "true" : "false"}
            data-target-agent={targetAgent?.id ?? ""}
            className={cn(
              "chat-input-box flex items-end gap-2 rounded-3xl border bg-secondary px-3 py-2 transition-all duration-300",
              isAgentMode ? "agent-composer-glow border-sky-400/75" : "border-input",
              dragging && "ring-2 ring-foreground/50",
            )}
          >
            <button
              type="button"
              disabled={!online || threadAttachments.length >= 10}
              onClick={() => {
                setFileMsg(null);
                void api()
                  ?.attachFiles({ spaceId, streamKey, originThreadId: threadId })
                  ?.catch(() => setFileMsg(t("Не удалось выбрать файл.")));
              }}
              data-testid="thread-attach"
              title={t("Приложить файл")}
              aria-label={t("Приложить файл")}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
            >
              <Paperclip className="h-4 w-4" />
            </button>
            <EmojiPicker input={inputRef} onInsert={(value, caret) => { setText(value, caret); picker.update(null); }} />
            <textarea
              ref={inputRef}
              rows={1}
              value={text}
              onChange={(e) => {
                setText(e.target.value, e.target.selectionStart);
                picker.update(e.target.selectionStart);
              }}
              onClick={() => picker.update(null)}
              onPaste={(e) => {
                if (!canAttach) return;
                const list = extractTransferFiles(e.clipboardData);
                if (list.length === 0) return;
                e.preventDefault();
                void attachDroppedFiles(list);
              }}
              onBlur={() => { resetCtrlState(); picker.update(null); }}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "k" || e.code === "KeyK")) {
                  resetCtrlState();
                  setCtrlPickerOpen(false);
                  return;
                }
                if (e.key === "Control") {
                  if (e.repeat || ctrlDownRef.current) return;
                  ctrlDownRef.current = true;
                  ctrlComboUsedRef.current = false;
                  ctrlHoldTriggeredRef.current = false;
                  clearCtrlHoldTimer();
                  ctrlHoldTimerRef.current = setTimeout(() => {
                    ctrlHoldTimerRef.current = undefined;
                    if (ctrlDownRef.current && !ctrlComboUsedRef.current) {
                      ctrlHoldTriggeredRef.current = true;
                      setCtrlPickerOpen(true);
                      setCtrlPickerIndex(0);
                    }
                  }, CTRL_HOLD_MS);
                  return;
                }
                if (ctrlDownRef.current || e.ctrlKey) {
                  ctrlComboUsedRef.current = true;
                  clearCtrlHoldTimer();
                }
                if (ctrlPickerOpen) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setCtrlPickerIndex((prev) => (prev + 1) % pickerOptions.length);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setCtrlPickerIndex((prev) => (prev - 1 + pickerOptions.length) % pickerOptions.length);
                    return;
                  }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const chosen = pickerOptions[ctrlPickerIndex];
                    if (chosen) selectCtrlOption(chosen);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    setCtrlPickerOpen(false);
                    return;
                  }
                }
                if (e.nativeEvent.isComposing || picker.keyDown(e)) return;
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit(e);
                }
              }}
              onKeyUp={(e) => {
                if (e.key === "Control") {
                  clearCtrlHoldTimer();
                  if (ctrlDownRef.current && !ctrlComboUsedRef.current && !ctrlHoldTriggeredRef.current) {
                    if (ctrlPickerOpen) {
                      setCtrlPickerOpen(false);
                    } else if (targetAgent !== null) {
                      setTargetAgent(null);
                    } else {
                      setTargetAgent({ id: ORCHESTRATOR_AGENT_ID, title: t("Оркестратор"), isOrchestrator: true });
                    }
                  }
                  ctrlDownRef.current = false;
                  ctrlComboUsedRef.current = false;
                  ctrlHoldTriggeredRef.current = false;
                }
              }}
              placeholder={
                targetAgent !== null
                  ? t("Сообщение для агента {name} (Ctrl — обычное сообщение)…", { name: targetAgent.title })
                  : t("Сообщение… @ участник или агент, # тред или пространство, Ctrl для агента")
              }
              data-testid="thread-input"
              className="max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[17px] leading-6 outline-none placeholder:text-muted-foreground"
            />
            <Button
              type="submit"
              disabled={Boolean(quotaBlockedBy) || uploading || (!text.trim() && ready.length === 0)}
              data-testid="thread-send"
              aria-label={t("Отправить")}
              className="h-9 w-9 shrink-0 rounded-full p-0"
            >
              <ArrowUp className="h-4 w-4" />
            </Button>
          </div>
        </form>
      )}
      </>
      )}
      </div>
      {previewTarget ? (
        <FilePreviewPane
          path={previewTarget.path}
          spaceId={previewTarget.spaceId ?? spaceId}
          sourceScope={previewTarget.sourceScope}
          versionId={previewTarget.versionId}
          threadId={threadId}
          canEdit={!isViewer && !previewTarget.sourceScope && !previewTarget.versionId}
          page={previewTarget.page}
          anchor={previewTarget.anchor}
          verified={previewTarget.verified}
          contextLevel={previewTarget.contextLevel}
          departmentName={previewTarget.departmentName}
          expiresAt={previewTarget.expiresAt}
          expired={previewTarget.expired}
          onClose={() => { setPreviewTarget(null); build.close(); }}
          onOpenExternal={() => void api()?.openSpaceFile(previewTarget.path, previewTarget.spaceId ?? spaceId)}
          onSave={() => void api()?.saveSpaceFile(previewTarget.path, previewTarget.spaceId ?? spaceId)}
          onPathChange={(nextPath, page) => setPreviewTarget({ path: nextPath, spaceId: previewTarget.spaceId, page })}
          onReviseWithAgent={!isViewer && !previewTarget.sourceScope ? handleReviseWithAgent : undefined}
        />
      ) : build.item ? (
        <FilePreviewPane progress={build.item} spaceId={spaceId} onClose={build.close} />
      ) : null}
    </div>
  );
}
