"use client";
import {ReactionCounts,MessageActions,MessageScope,useActions,ReplyBar,useMessageKeys,messageRef} from "./message-actions";

import { addressedToAtlas, newDialogRequest, privateQuestion } from "@/lib/atlas-navigation";
import { AtlasFeedback, NewDialogShortcut, PrivateHint, useAtlas, useWorkspaceDraft } from "./atlas-guide";
import { TelegramFragment } from "./telegram";

import { EmojiPicker } from "./ui/mascot-emoji";
import { Suspense, lazy, Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, AtSign, Bot, Check, CheckCheck, Clock, ListChecks, Paperclip, RotateCw, ShieldCheck, Square, UsersRound, X } from "lucide-react";
import { contextIndexKey } from "../../src/shared/context";
import type { Approval, DialogItem, Task } from "../../src/shared/dialog";
import { displaySpaceMemberName, parseSpaceStreamKey, resolveSpaceMember, spaceStreamKey } from "../../src/shared/spaces";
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
import { useDialogStream } from "@/lib/dialog-store";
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
import { Noli } from "@/components/ui/noli";
import { groupDialogItems, ToolActivityLine } from "@/components/tool-activity";
import { sending, measureSpace } from "@/lib/space-timing";
import { useFollowFeed } from "./use-follow-feed";
import { useVirtualFeed, VirtualFeedItem } from "@/components/virtual-feed";
import { VirtualSpacer } from "@/components/virtual-spacer";
import { AgentRecipients, ATLAS_ID } from "./agent-recipients";
import { OrchestratorAvatar, UserAvatar } from "@/components/user-avatar";

const FINAL = new Set(["completed", "failed", "cancelled", "expired"]);
const CTRL_HOLD_MS = 350;

type TargetAgent = {
  readonly id: string;
  readonly title: string;
  readonly isOrchestrator?: boolean;
  readonly autoTeam?: boolean;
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
    .replace(/\[harness\]/g, `[${t("Атлас")}]`);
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

interface ThreadPreviewTarget {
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
}

function ClarifyTask({ task, streamKey }: { task: Task; streamKey: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const target = parseSpaceStreamKey(streamKey);
  if (!target) return null;
  if (!open) return (
    <button type="button" className="rounded-full px-2 py-1 text-xs font-medium text-brand hover:bg-accent"
      onClick={() => setOpen(true)} data-testid="thread-task-clarify">{t("Уточнить")}</button>
  );
  return (
    <form className="order-last flex w-full items-center gap-2" onSubmit={(event) => {
      event.preventDefault();
      const text = String(new FormData(event.currentTarget).get("text") ?? "").trim();
      if (!text) return;
      void api()?.sendMessage(text, undefined, { ...target, mentions: [`team:follow:${task.taskId}`] });
      setOpen(false);
    }}>
      <input autoFocus name="text" aria-label={t("Уточнение для {name}", { name: task.author?.name ?? task.title })}
        placeholder={t("Уточнение для {name}", { name: task.author?.name ?? task.title })}
        className="min-w-0 flex-1 rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground"
        onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }} />
      <Button type="submit" aria-label={t("Отправить")}><ArrowUp className="size-4" /></Button>
      <button type="button" aria-label={t("Отмена")} onClick={() => setOpen(false)}><X className="size-4" /></button>
    </form>
  );
}

const SpaceThreadRow = memo(function SpaceThreadRow({
  item,
  spaceId,
  streamKey,
  isViewer,
  selfUserId,
  effectiveOtherWatermark,
  members,
  references,
  highlighted,
  readersForSeq,
  task,
  approval,
  indexStatus,
  quotaChecking,
  openLink,
  openAttachment,
  onOpenReference,
  onOpenCitation,
  onOpenReaders,
  onCloseReaders,
  onOpenArtifact,
  onSaveArtifact,
  onInspectBuild,
  onCheckQuota,
}: {
  item: DialogItem;
  spaceId: string;
  streamKey: string;
  isViewer: boolean;
  selfUserId?: string;
  effectiveOtherWatermark: number;
  members?: readonly SpaceMemberView[];
  references: ReadonlyMap<string, Reference>;
  highlighted: boolean;
  readersForSeq: { seq: number; loading: boolean; list: readonly ThreadReaderView[] } | null;
  task?: Task;
  approval?: Approval;
  indexStatus?: IndexStatus;
  quotaChecking: boolean;
  openLink: (url: string) => void;
  openAttachment: (path: string) => void;
  onOpenReference?: (ref: Reference) => void;
  onOpenCitation: (citation: CitationRef) => void;
  onOpenReaders: (seq: number) => void;
  onCloseReaders: () => void;
  onOpenArtifact: (path: string, page?: ArtifactPageMeta, doc?: ArtifactDocMeta) => void;
  onSaveArtifact: (path: string) => void;
  onInspectBuild: (runId: string) => void;
  onCheckQuota?: () => void;
}) {
  const { t, locale } = useI18n();
  switch (item.kind) {
    case "user": {
      const member = resolveSpaceMember(members, item.author?.id);
      const authorName = displaySpaceMemberName(members, item.author?.id, item.author?.name, t("Участник"));
      const rLabel = roleBadge(item.author?.role ?? member?.role, t);
      const isOwn = Boolean(selfUserId && item.author?.id === selfUserId);
      const isRead = Boolean(item.seq && item.seq <= effectiveOtherWatermark);

      return (
        <div
          data-message-id={item.id}
          data-search-highlighted={highlighted ? "true" : undefined}
          className={cn(
            "anim-rise flex items-start justify-start gap-3 rounded-2xl transition-all duration-300",
            highlighted && "bg-amber-400/15 p-1 ring-2 ring-amber-400/70",
          )}
          data-testid="thread-msg-user"
          data-status={item.status}
        >
          <UserAvatar
            name={authorName}
            email={member?.email}
            avatarUrl={member?.avatarUrl}
            seed={item.author?.id ?? authorName}
            size="lg"
            className="mt-0.5"
          />
          <div className={cn("relative min-w-0 max-w-[85%] rounded-2xl border border-border bg-card px-4 py-2.5 text-[17px] [overflow-wrap:anywhere]", isOwn && "light:bg-secondary")}>
            <MessageActions item={item} header={<div className="flex min-w-0 items-center gap-1.5 text-xs">
              <span className="truncate font-medium text-foreground" data-testid="msg-author">
                {authorName}
              </span>
              {rLabel ? (
                <span className="hidden md:inline-block rounded-full bg-accent px-2 py-0.5 text-[11px] text-muted-foreground" data-testid="msg-author-role">
                  {rLabel}
                </span>
              ) : null}
              <AgentRecipients ids={item.addressedAgentIds} references={references} />
</div>} tail={<>
              {isOwn && item.status === "sending" ? (
                <span className="inline-flex items-center text-muted-foreground" data-testid="msg-status-sending" title={t("Отправка…")}>
                  <Clock className="h-3 w-3" />
                </span>
              ) : isOwn && item.status === "sent" && isRead && item.seq ? (
                <button
                  type="button"
                  data-testid="msg-status-read"
                  title={t("Просмотрено")}
                  aria-label={t("Просмотрено")}
                  onClick={() => onOpenReaders(item.seq!)}
                  className="inline-flex items-center text-info transition-colors hover:text-info"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                </button>
              ) : isOwn && item.status === "sent" ? (
                <span className="inline-flex items-center text-muted-foreground" data-testid="msg-status-sent" title={t("Отправлено")}>
                  <Check className="h-3.5 w-3.5" />
                </span>
              ) : null}
</>}/>
            <p className="leading-relaxed whitespace-pre-wrap">
              <ReferenceText text={item.text} index={references} onOpen={onOpenReference} />
            </p>
            {item.attachments?.length ? <SentAttachments paths={item.attachments} onOpen={openAttachment} /> : null}
            <ReactionCounts item={item}/>
            {item.seq && readersForSeq?.seq === item.seq ? (
              <div
                data-testid="readers-popover"
                className="mt-2 rounded-xl border border-border bg-background/95 p-2 text-xs shadow-lg"
              >
                <div className="mb-1 flex items-center justify-between gap-2 font-medium text-muted-foreground">
                  <span>{t("Просмотрено")}</span>
                  <button type="button" onClick={onCloseReaders} aria-label={t("Закрыть")} className="hover:text-foreground">
                    <X className="h-3 w-3" />
                  </button>
                </div>
                {readersForSeq.loading ? (
                  <p className="text-muted-foreground">{t("Загрузка…")}</p>
                ) : readersForSeq.list.length === 0 ? (
                  <p className="text-muted-foreground">{t("Пока никто не прочитал")}</p>
                ) : (
                  <ul className="space-y-1">
                    {readersForSeq.list.map((r) => {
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
            {item.status === "sending" ? <p className="mt-1 text-xs text-muted-foreground">{t("Отправка…")}</p> : null}
            {item.status === "failed" && !isViewer ? (
              <p className="mt-1 flex items-center gap-1 text-xs text-danger">
                {t("Не отправлено.")}
                <button
                  type="button"
                  className="inline-flex items-center gap-1 underline"
                  data-testid="thread-retry"
                  onClick={() => void api()?.retryMessage(item.id, streamKey)}
                >
                  <RotateCw className="h-3 w-3" /> {t("Повторить")}
                </button>
              </p>
            ) : null}
          </div>
        </div>
      );
    }
    case "assistant": {
      const isOrchestrator = !item.author?.id || item.author.id === ATLAS_ID;
      return (
        <div
          data-source-id={item.runId} data-message-id={item.id}
          data-search-highlighted={highlighted ? "true" : undefined}
          className={cn(
            "anim-rise flex items-start gap-3 rounded-2xl transition-all duration-300",
            highlighted && "bg-amber-400/15 p-1 ring-2 ring-amber-400/70",
          )}
          data-testid="thread-msg-agent"
          data-final={String(item.final)}
        >
          {isOrchestrator ? (
            <OrchestratorAvatar size="lg" spin={!item.final} className="mt-0.5" />
          ) : (
            <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent text-brand">
              {item.final ? <Bot className="h-4 w-4" /> : <SpiralMark spin className="h-4 w-4" />}
            </span>
          )}
          <div className="min-w-0 flex-1 rounded-2xl border border-border bg-card/50 px-4 py-3 text-[17px] leading-relaxed">
            <MessageActions item={item} header={<div className="flex min-w-0 items-center gap-1.5 text-xs">
              <span className="truncate font-medium text-foreground light:font-semibold light:text-brand" data-testid="agent-author">
                {isOrchestrator
                  ? t("Атлас")
                  : (item.author?.name ?? t("Агент"))}
              </span>
              {item.author?.agentVersion ? (
                <span className="rounded-full bg-accent px-2 py-0.5 font-mono text-[11px]" data-testid="agent-version">
                  v{item.author.agentVersion}
                </span>
              ) : null}
</div>}/>
            <Markdown text={item.text} openLink={openLink} citations={item.citations} onOpenCitation={onOpenCitation} />
            {isOrchestrator && item.final && <NewDialogShortcut text={item.text}/>}
            <CitationList citations={item.citations} onOpenCitation={onOpenCitation} />
            <ReactionCounts item={item} />
          </div>
        </div>
      );
    }
    case "tool":
      if (item.artifact && item.outcome === "ok") {
        const path = item.artifact.path;
        const page = item.artifact.page;
        const doc = item.artifact.doc;
        return (
          <ArtifactCard
            spaceId={spaceId}
            title={item.artifact.title}
            mediaType={item.artifact.mediaType}
            path={path}
            page={page}
            doc={doc}
            indexStatus={indexStatus}
            onOpen={() => onOpenArtifact(path, page, doc)}
            onSave={() => onSaveArtifact(path)}
          />
        );
      }
      return null;
    case "page_progress":
      return <PageProgressCard item={item} onInspect={() => onInspectBuild(item.runId)} spaceId={spaceId} className="ms-11" />;
    case "quota_exceeded":
      return (
        <QuotaExceededCard
          quota={item.quota}
          onCheckStatus={onCheckQuota}
          checking={quotaChecking}
          className="ms-11"
        />
      );
    case "task": {
      if (!task) return null;
      const done = FINAL.has(task.status);
      if (task.kind === "agent_run" && !done) {
        const title = displayThreadTaskTitle(task.title, members, t);
        return (
          <div id={"thread-run-" + task.taskId} tabIndex={-1} className="ms-11 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm text-muted-foreground focus:outline-2 focus:outline-brand" data-testid="thread-task" data-status={task.status}>
            {task.author?.id === ATLAS_ID ? <OrchestratorAvatar size="sm" spin={task.status === "running"} /> :
              <SpiralMark spin={task.status === "running"} className="size-4 shrink-0 text-brand" />}
            {task.author?.kind === "agent" && <div className="min-w-0 flex-1">
              <p className="truncate font-medium text-foreground">{task.author.id === ATLAS_ID ? t("Атлас") : task.author.name || task.author.id}</p>
              <p className="truncate text-xs" title={title}>{title}</p>
            </div>}
            <span role="status">{taskStatusLabel(task.status, t)}{task.status==="waiting_approval" && task.initiatedBy && (
              <span className="font-medium"> · {task.initiatedBy===selfUserId ? t("Вы") : members?.find(m=>m.userId===task.initiatedBy)?.name || task.initiatedBy}</span>
            )}</span>
            {!isViewer && selfUserId && task.initiatedBy === selfUserId && task.author?.kind === "agent" &&
              task.author.id !== ATLAS_ID && <ClarifyTask task={task} streamKey={streamKey} />}
            {!isViewer && (task.status!=="waiting_approval" || (!!selfUserId && task.initiatedBy===selfUserId)) && (
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs hover:bg-accent hover:text-foreground"
                data-testid="thread-task-cancel"
                title={title}
                aria-label={`${t("Остановить")} — ${task.author?.name ?? title}`}
                onClick={() => void api()?.cancelTask(task.taskId)}
              >
                <Square className="size-3" /> {t("Остановить")}
              </button>
            )}
          </div>
        );
      }
      return (
        <div className="chat-card anim-rise ms-11 flex items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3 text-sm" data-testid="thread-task" data-status={task.status}>
          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent">
            {done ? <ListChecks className="h-4 w-4 text-muted-foreground" /> : <SpiralMark spin className="h-4 w-4" />}
          </span>
          <div className="min-w-0">
            <p className="truncate font-medium">{displayThreadTaskTitle(task.title, members, t)}</p>
            <p className="text-xs text-muted-foreground">{taskStatusLabel(task.status, t)}</p>
          </div>
          {!done && !isViewer ? (
            <Button variant="outline" className="ms-auto" data-testid="thread-task-cancel" onClick={() => void api()?.cancelTask(task.taskId)}>
              <Square className="h-3 w-3" /> {t("Остановить")}
            </Button>
          ) : null}
        </div>
      );
    }
    case "approval": {
      if (!approval || isViewer || !selfUserId || approval.initiatedBy !== selfUserId) return null;
      return (
        <div
          className={cn(
            "chat-card anim-rise ms-11 flex items-center gap-3 rounded-2xl border px-4 py-3 text-sm",
            approval.outcome === undefined ? "border-foreground/40 bg-foreground/[0.06]" : "border-border bg-card",
          )}
          data-testid="thread-approval"
          data-outcome={approval.outcome ?? "pending"}
        >
          <ShieldCheck className={cn("h-4 w-4 shrink-0", approval.outcome === undefined ? "text-brand" : "text-muted-foreground")} />
          <span>
            {t("Нужно согласование:")} <span className="font-mono">{approval.tool}</span>
          </span>
          {approval.outcome === undefined ? (
            !isViewer ? (
              <Button className="ms-auto" data-testid="thread-approval-open" onClick={() => void api()?.openApproval(approval.requestId)}>
                {t("Рассмотреть")}
              </Button>
            ) : (
              <span className="ms-auto text-xs text-muted-foreground">{t("Ожидает решения")}</span>
            )
          ) : (
            <span className="ms-auto text-muted-foreground">
              {t({ approved: "разрешено", rejected: "отклонено", withdrawn: "снято", expired: "истекло" }[approval.outcome])}
            </span>
          )}
        </div>
      );
    }
    case "notification":
      return null;
  }
});

const CodingPanel = lazy(()=>import("./coding-agents").then(m=>({default:m.CodingPanel})));
const SpaceThreadComposer = memo(function SpaceThreadComposer({
  spaceId,
  spaceTitle,
  threadId,
  threadTitle,
  threadTitleText,
  streamKey,
  selfUserId,
  online,
  canAttach,
  dragging,
  spaces,
  agents,
  references,
  threadAttachments,
  fileMsg,
  indexStatusByKey,
  contextsRefreshNonce,
  quotaBlockedBy,
  quotaChecking,
  draftInsert,
  onCheckQuota,
  onSetFileMsg,
  onRemoveAttachment,
  onAttachDroppedFiles,
  onSent,
  onOpenContextsTab,
  onContextsChanged,
  onOpenContextFile,
}: {
  spaceId: string;
  spaceTitle?: string;
  threadId: string;
  threadTitle: ReactNode;
  threadTitleText?: string;
  streamKey: string;
  selfUserId?: string;
  online: boolean;
  canAttach: boolean;
  dragging: boolean;
  spaces?: readonly SpaceSummary[];
  agents: readonly SpaceAgentView[];
  references: ReadonlyMap<string, Reference>;
  threadAttachments: readonly AttachmentEvent[];
  fileMsg: string | null;
  indexStatusByKey?: Readonly<Record<string, IndexStatus>>;
  contextsRefreshNonce: number;
  quotaBlockedBy: QuotaExceededDetail | null;
  quotaChecking: boolean;
  draftInsert: { readonly docPath: string; readonly nonce: number } | null;
  onCheckQuota?: () => void;
  onSetFileMsg: (msg: string | null) => void;
  onRemoveAttachment: (id: string) => void;
  onAttachDroppedFiles: (files: readonly File[]) => Promise<void> | void;
  onSent: (streamKey: string) => void;
  onOpenContextsTab?: (contextId?: string) => void;
  onContextsChanged?: () => void;
  onOpenContextFile: (target: ThreadPreviewTarget) => void;
}) {
  const t = useT();
  const uploading = threadAttachments.some((a) => a.state === "uploading");
  const ready = threadAttachments.flatMap((a) => (a.state === "ready" && a.path ? [a.path] : []));
  const [drafts, setDrafts] = useWorkspaceDraft<Record<string, { text: string; refs?: DraftReference[]; targets: TargetAgent[] }>>("threads",{});
  const { text = "", refs = [], targets = [] } = drafts[streamKey] ?? {};
  const targetAgent = targets[0] ?? null;
  const autoTeam = Boolean(targetAgent?.autoTeam);
  const [teamOpen, setTeamOpen] = useState(false);
  const setText = (value: string, caret = value.length, added?: DraftReference) => {
    const next = editReferences(text, value, refs, caret);
    setDrafts((prev) => ({ ...prev, [streamKey]: { text: value, targets, refs: added ? [...next, added] : next } }));
  };
  const selectTeam = (next: TargetAgent[]) => setDrafts((prev) => ({ ...prev, [streamKey]: { text, refs, targets: next } }));
  const setTargetAgent = (agent: TargetAgent | null) => {
    selectTeam(agent ? [agent] : []);
    setTeamOpen(false);
  };
  const [ctrlPickerOpen, setCtrlPickerOpen] = useState(false);
  const [ctrlPickerIndex, setCtrlPickerIndex] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pendingCaret = useRef<number | null>(null);
  const lastInsertNonceRef = useRef<number | null>(null);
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
    ctrlDownRef.current = false;
    ctrlComboUsedRef.current = false;
    ctrlHoldTriggeredRef.current = false;
    setCtrlPickerOpen(false);
    setCtrlPickerIndex(0);
    setTeamOpen(false);
  }, [clearCtrlHoldTimer, spaceId, threadId]);

  useEffect(() => {
    window.addEventListener("blur", resetCtrlState);
    return () => {
      window.removeEventListener("blur", resetCtrlState);
      resetCtrlState();
    };
  }, [resetCtrlState]);

  useEffect(() => {
    if (!draftInsert || lastInsertNonceRef.current === draftInsert.nonce) return;
    lastInsertNonceRef.current = draftInsert.nonce;
    const prompt = t("Доработай документ {path}: ", { path: draftInsert.docPath });
    setDrafts((prev) => {
      const curr = prev[streamKey] ?? { text: "", targets: [] };
      const nextText = curr.text.includes(draftInsert.docPath) ? curr.text : `${curr.text ? `${curr.text}\n` : ""}${prompt}`;
      return { ...prev, [streamKey]: { ...curr, text: nextText } };
    });
    inputRef.current?.focus();
  }, [draftInsert, streamKey, t]);

  const activeAgents = agents.filter((a) => a.status === "active");
  const activeIds = new Set(activeAgents.map((a) => a.agentId));
  const message = encodeReferences(text, refs);
  const explicit = new Set<string>();
  for (const match of message.matchAll(/(?:^|\s)@([\p{L}0-9_.:-]+)/gu)) {
    const id = match[1]?.replace(/[.:]+$/, "");
    if (!id) continue;
    if (activeIds.has(id) || id === ATLAS_ID) explicit.add(`agent:${id}`);
    else if (id.toLowerCase() === "atlas" || id.toLowerCase() === t("Атлас").toLowerCase() || /^атлас$/iu.test(id)) explicit.add(`agent:${ATLAS_ID}`);
    else if (id.startsWith("user:")) explicit.add(id);
  }
  const selected = new Set(targets.map((agent) => agent.id));
  const control = !ready.length && /^\/(quiet|participate)$/i.test(message.trim());
  const mentions = new Set(control ? [] : [...targets.map((a) => `agent:${a.id}`), ...explicit]);
  if (autoTeam && !control) mentions.add("team:auto");
  const recipients = [...mentions].filter((id) => id.startsWith("agent:"));
  const isAgentMode = recipients.length > 0;
  const teamError = autoTeam && recipients.length > 1 ? t("Уберите упоминания агентов или выберите команду вручную.")
    : mentions.size > 20 ? t("В одном сообщении допускается до 20 упоминаний.")
    : targets.some(a => !a.isOrchestrator && !activeIds.has(a.id)) ? t("Агент больше недоступен. Обновите выбор.") : null;
  const pickerOptions: CtrlPickerOption[] = [
    { id: ATLAS_ID, title: t("Атлас"), subtitle: t("Общий агент треда"), isOrchestrator: true },
    ...activeAgents.filter((a) => a.agentId !== ATLAS_ID).map((a) => ({ id: a.agentId, title: a.title, subtitle: `@${a.agentId}` })),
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

  const picker = useReferencePicker(references, text, spaceId, threadId, (start, endPos, label, token) => {
    const next = text.slice(0, start) + label + " " + text.slice(endPos);
    const caret = start + label.length + 1;
    setText(next, caret, token ? { start, end: caret - 1, token } : undefined);
    pendingCaret.current = caret;
  });

  const atlas = useAtlas();
  const actions=useActions(),keys=useMessageKeys();
  const [coding,showCoding]=useState({streamKey:"",nonce:0});
  const codingPrefix=/^\s*(?:@codex|\/codex|@(?:Атлас|Atlas)[,，]?\s+(?:(?:передай|отправь|поручи)\s+(?:в\s+)?)?@?codex)(?=\s|$|[:,])\s*[:,]?\s*/i;
  const replyToAtlas = actions?.reply?.kind==="assistant" && (!actions.reply.author?.id || actions.reply.author.id===ATLAS_ID);
  const toAtlas = addressedToAtlas(text) || mentions.has("agent:"+ATLAS_ID) || replyToAtlas;
  const toOthers = [...mentions].some(m=>m!=="agent:"+ATLAS_ID) || (actions?.reply && !replyToAtlas && !toAtlas);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if(codingPrefix.test(text)&&!actions?.reply&&!threadAttachments.length&&api()?.connectors){
      showCoding(prev=>({streamKey,nonce:prev.nonce+1}));
      return;
    }
    // Local navigation belongs to the sender, including when replying to Atlas.
    // Never publish the navigation request, quote or attachments on failure.
    if (!toOthers && atlas?.ask(text,{streamKey,addressed:toAtlas,attached:threadAttachments.length>0})) {
      if (!newDialogRequest(text)) {
        actions?.choose();
        picker.update(null);
        setText("");
      }
      return;
    }
    if (uploading || Boolean(quotaBlockedBy)) return;
    const v = message.trim() || (ready.length > 0 ? t("Посмотри приложенные файлы.") : "");
    if (!v) return;
    if (teamError || (isAgentMode && !online)) return;
    const foundMentions = [...mentions];
    if(actions?.reply){
      void actions.run({...messageRef(actions.reply,true),op:"reply",text:v,mentions:foundMentions,attachments:ready}).then(result=>{
        if(!result)return;
        actions.choose();picker.update(null);
        setDrafts(prev=>prev[streamKey]?.text===text?{...prev,[streamKey]:{text:"",targets:autoTeam||recipients.length>1?[]:targets}}:prev);
        if(threadAttachments.length)onSent(streamKey);
      });
      return;
    }
    picker.update(null);
    setTeamOpen(false);
    // Keep the existing Ctrl single-agent conversation. A team is chosen for one request.
    setDrafts((prev) => ({ ...prev, [streamKey]: { text: "", targets: autoTeam || recipients.length > 1 ? [] : targets } }));
    sending(streamKey);
    void api()?.sendMessage(
      v,
      ready.length > 0 ? ready : undefined,
      foundMentions.length > 0 ? { spaceId, threadId, mentions: foundMentions } : { spaceId, threadId },
    );
    if (threadAttachments.length > 0) onSent(streamKey);
  };

  return (
    <form
      onSubmit={submit}
      className="chat-composer relative mx-auto w-full max-w-chat px-6 pb-5 pt-2"
      data-testid="thread-composer"
    >
      <Suspense fallback={null}>
        <CodingPanel key={streamKey} space={spaceId} thread={threadId} mine={selfUserId}
          trigger={coding.streamKey===streamKey?coding.nonce:0}
          input={text.replace(codingPrefix,"")} clear={()=>{picker.update(null);setText("")}}/>
      </Suspense>
      <AtlasFeedback inChat/>
      <ReplyBar/>
      {privateQuestion(text) && <PrivateHint/>}
      <ContextBar
        spaceId={spaceId}
        spaceTitle={spaceTitle}
        threadId={threadId}
        threadTitle={threadTitleText ?? (typeof threadTitle === "string" ? threadTitle : undefined)}
        selfUserId={selfUserId}
        online={online}
        canAttach={true}
        spaces={spaces}
        refreshNonce={contextsRefreshNonce}
        onOpenContextsTab={onOpenContextsTab}
        onAttached={onContextsChanged}
        onOpenFile={(req) =>
          onOpenContextFile({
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
      {teamOpen && (
        <section aria-label={t("Команда агентов")} data-testid="team-picker" className="mb-2 max-h-[37vh] overflow-y-auto rounded-2xl border border-border bg-card p-3 shadow-sm"
          onKeyDown={(e) => { if (e.key === "Escape") { setTeamOpen(false); inputRef.current?.focus(); } }}>
          <div className="mb-2 flex items-center justify-between gap-3">
            <strong className="text-sm">{t("Команда агентов")}</strong>
            <button type="button" className="rounded-lg px-3 py-1 text-sm font-medium text-brand hover:bg-accent"
              onClick={() => { setTeamOpen(false); inputRef.current?.focus(); }}>{t("Готово")}</button>
          </div>
          <button type="button" data-testid="team-auto" aria-pressed={autoTeam}
            className="flex w-full items-center gap-3 rounded-xl bg-brand/5 px-3 py-2 text-start hover:bg-brand/10"
            onClick={() => {
              setTargetAgent({ id: ATLAS_ID, title: t("Атлас"), isOrchestrator: true, autoTeam: true });
              inputRef.current?.focus();
            }}>
            <OrchestratorAvatar size="xs" />
            <span><strong className="block text-sm">{t("Поручить Атласу")}</strong>
              <span className="block text-xs text-muted-foreground">{t("Выберет до четырёх специалистов, раздаст задачи и соберёт итог.")}</span>
            </span>
          </button>
          <p className="px-2 pt-3 pb-1 text-xs text-muted-foreground">{t("Или выберите агентов. Каждый получит запрос и вложения.")}</p>
          <div className="grid max-h-36 gap-1 overflow-y-auto sm:grid-cols-2">
            {activeAgents.filter((a) => a.agentId !== ATLAS_ID).map(({ agentId, title }) => (
              <label key={agentId} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-accent has-checked:bg-brand/10">
                <input type="checkbox" className="size-4 shrink-0 accent-brand" data-agent-id={agentId} checked={selected.has(agentId)}
                  onChange={(e) => selectTeam(e.target.checked
                    ? [...targets.filter(a => !a.isOrchestrator), { id: agentId, title }]
                    : targets.filter(a => a.id !== agentId))} />
                <span className="truncate">{title}</span>
              </label>
            ))}
          </div>
          <p className="mt-2 border-t border-border px-2 pt-2 text-xs text-muted-foreground">{t("Атлас может сам вступить в разговор. Отправьте /quiet для тишины или /participate для возобновления.")}</p>
        </section>
      )}
      {targets.length > 0 && (
        <div className="mb-2 flex max-h-24 flex-wrap items-center gap-1.5 overflow-y-auto" data-testid="agent-target-badge">
          {targets.map((target) => (
            <span key={target.id} className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-sky-400/50 bg-sky-500/10 px-2.5 py-1 text-xs text-info">
              {target.isOrchestrator ? <OrchestratorAvatar size="xs" /> : <Bot className="size-3.5" />}
              <span className="truncate">{targets.length === 1 && !autoTeam && t("Для агента:")} <strong>{target.autoTeam ? t("Поручить Атласу") : target.title}</strong></span>
              <button type="button" data-testid="agent-target-clear" aria-label={t("Убрать {name}", { name: target.title })}
                onClick={() => { selectTeam(targets.filter(a => a.id !== target.id)); inputRef.current?.focus(); }}
                className="rounded-full p-0.5 hover:bg-sky-400/20"><X className="size-3" /></button>
            </span>
          ))}
        </div>
      )}
      {teamError ? <p className="mb-2 text-xs text-danger" role="alert">{teamError}</p> : recipients.length > 1 && (
        <p className="mb-2 text-xs text-muted-foreground" data-testid="team-count">{t("Параллельных запусков: {n}", { n: recipients.length })}</p>
      )}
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
            onSetFileMsg(null);
            void api()
              ?.attachFiles({ spaceId, streamKey, originThreadId: threadId })
              ?.catch(() => onSetFileMsg(t("Не удалось выбрать файл.")));
          }}
          data-atlas="thread-attach" data-testid="thread-attach"
          title={t("Приложить файл")}
          aria-label={t("Приложить файл")}
          className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40"
        >
          <Paperclip className="h-4 w-4" />
        </button>
        <button type="button" data-testid="team-trigger" aria-label={t("Команда агентов")} title={t("Команда агентов")}
          onClick={() => { setCtrlPickerOpen(false); picker.update(null); setTeamOpen((open) => !open); }}
          aria-expanded={teamOpen} className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-brand/10 aria-expanded:text-brand">
          <UsersRound className="size-[18px]" />
        </button>
        <EmojiPicker input={inputRef} onInsert={(value, caret) => { setText(value, caret); picker.update(null); }} />
        <textarea onKeyDownCapture={keys}
          ref={inputRef}
          rows={1}
          value={text}
          onChange={(e) => {
            setTeamOpen(false);
            setText(e.target.value, e.target.selectionStart);
            picker.update(e.target.selectionStart);
          }}
          onClick={() => picker.update(null)}
          onPaste={(e) => {
            if (!canAttach) return;
            const list = extractTransferFiles(e.clipboardData);
            if (list.length === 0) return;
            e.preventDefault();
            void onAttachDroppedFiles(list);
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
                  setTeamOpen(false);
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
                  setTargetAgent({ id: ATLAS_ID, title: t("Атлас"), isOrchestrator: true });
                }
              }
              ctrlDownRef.current = false;
              ctrlComboUsedRef.current = false;
              ctrlHoldTriggeredRef.current = false;
            }
          }}
          placeholder={
            autoTeam ? t("Какой результат должна получить команда?") : targets.length > 1 ? t("Общий запрос выбранным агентам…") : targetAgent !== null
              ? t("Сообщение для агента {name} (Ctrl — обычное сообщение)…", { name: targetAgent.title })
              : t("Сообщение… @ участник или агент, # тред или пространство, Ctrl для агента")
          }
          data-testid="thread-input"
          className="field-sizing-content max-h-40 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[17px] leading-6 outline-none placeholder:text-muted-foreground"
        />
        <Button
          type="submit"
          disabled={Boolean(teamError || quotaBlockedBy) || (isAgentMode && !online) || uploading || (!text.trim() && ready.length === 0)}
          data-testid="thread-send"
          aria-label={t("Отправить")}
          className="h-9 w-9 shrink-0 rounded-full p-0"
        >
          <ArrowUp className="h-4 w-4" />
        </Button>
      </div>
    </form>
  );
});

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
  dialog: dialogProp,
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
  dialog?: DialogState;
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
  const { t } = useI18n();
  const streamKey = spaceStreamKey(spaceId, threadId);
  const storeDialog = useDialogStream(streamKey);
  const dialog = dialogProp ?? storeDialog;
  const isViewer = spaceRole === "viewer";
  // The reply is the outcome of a thread run. Keep its bookkeeping out of the conversation,
  // including when a snapshot appends old tasks after all the messages.
  const feedItems = useMemo(() => dialog.items.filter((item) => {
    if (item.kind !== "task") return true;
    const task = dialog.tasks[item.id];
    return task && !(task.kind === "agent_run" && task.status === "completed");
  }), [dialog.items, dialog.tasks]);
  const feedEntries = useMemo(() => groupDialogItems(feedItems), [feedItems]);
  const threadAttachments = useMemo(() => attachments.filter((a) => a.streamKey === streamKey), [attachments, streamKey]);

  const [fileMsg, setFileMsg] = useState<string | null>(null);
  const [dbCitationNotice, setDbCitationNotice] = useState<CitationRef | null>(null);
  const [telegram, setTelegram] = useState<CitationRef | null>(null);
  const [previewTarget, setPreviewTarget] = useState<ThreadPreviewTarget | null>(null);
  useEffect(() => { setTelegram(null); }, [previewTarget, spaceId, threadId]);
  const [draftInsert, setDraftInsert] = useState<{ readonly docPath: string; readonly nonce: number } | null>(null);
  const draftInsertSeqRef = useRef(0);
  const lastReviseNonceRef = useRef<number | null>(null);
  const build = usePageBuildPreview(dialog.items);
  const buildOpenRef = useRef(build.open);
  buildOpenRef.current = build.open;
  const inspectBuild = useCallback((runId: string) => {
    setPreviewTarget(null);
    buildOpenRef.current(runId);
  }, []);
  const [initialReadFloor, setInitialReadFloor] = useState<number | null>(null);
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [belowUnread, setBelowUnread] = useState(0);
  const [readersState, setReadersState] = useState<{ seq: number; loading: boolean; list: readonly ThreadReaderView[] } | null>(null);
  const [historical, setHistorical] = useState<{ state: HistoricalContextState; nonce: number } | null>(null);
  const historyNonceRef = useRef(0);
  const fetchedFocusNonceRef = useRef<number | null>(null);
  const files = useSpaceFileActions(setFileMsg, spaceId);
  const filesOpenRef = useRef(files.open);
  filesOpenRef.current = files.open;
  const filesSaveRef = useRef(files.save);
  filesSaveRef.current = files.save;
  const canAttach = !isViewer && online;
  const { dragging, dropHandlers, attachDroppedFiles, resetDragging } = useFileDrop({
    enabled: canAttach,
    target: { spaceId, streamKey, originThreadId: threadId },
    onError: setFileMsg,
    t,
  });
  const openAttachment = useCallback(
    (path: string) =>
      isTextPreviewablePath(path) || isDocxPath(path) || isPdfPath(path) || isImagePath(path) || isTabularPath(path)
        ? setPreviewTarget({ path })
        : filesOpenRef.current(path),
    [],
  );
  const handleOpenArtifact = useCallback((path: string, page?: ArtifactPageMeta, doc?: ArtifactDocMeta) => {
    setPreviewTarget({ path, page, doc });
  }, []);
  const handleSaveArtifact = useCallback((path: string) => {
    filesSaveRef.current(path);
  }, []);
  const handleCloseReaders = useCallback(() => setReadersState(null), []);
  useEffect(() => {
    setDbCitationNotice(null);
  }, [spaceId, threadId]);
  const handleOpenCitation = useCallback(
    (c: CitationRef) => {
      if (c.sourceId.startsWith("external_chat/")) {
        setPreviewTarget(null);
        setTelegram(c);
        return;
      }
      setTelegram(null);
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
  const unreadGap = dialog.historyBefore !== undefined && effectiveLastRead < dialog.historyBefore - 1;
  const targetReadSeq = unreadGap || historical ? 0 : dialog.items.length > 0 ? Math.max(maxItemSeq, latestSeq ?? 0) : maxItemSeq;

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
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const loadingRef = useRef<symbol | null>(null);
  const anchor = useRef<{ id: string; top: number; before: number } | null>(null);
  useEffect(() => {
    loadingRef.current = null;
    anchor.current = null;
    setOlderFailed(false);
    setLoadingOlder(false);
  }, [streamKey]);
  const loadOlder = useCallback(async () => {
    const before = dialog.historyBefore;
    const el = scroller.current;
    if (!before || !online || !el || loadingRef.current) return;
    const token = Symbol();
    loadingRef.current = token;
    const top = el.getBoundingClientRect().top;
    const row = Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]")).find(node => node.getBoundingClientRect().bottom >= top);
    anchor.current = row?.dataset.messageId ? { id: row.dataset.messageId, top: row.getBoundingClientRect().top, before } : null;
    setLoadingOlder(true);
    setOlderFailed(false);
    try {
      const started = performance.now();
      const res = await api()?.olderMessages({spaceId, threadId, beforeSeq: before});
      if (res?.ok && res.value) measureSpace("older", started);
      if (loadingRef.current === token && (!res?.ok || !res.value)) setOlderFailed(true);
    } catch {
      if (loadingRef.current === token) setOlderFailed(true);
    } finally {
      if (loadingRef.current === token) {
        loadingRef.current = null;
        setLoadingOlder(false);
      }
    }
  }, [dialog.historyBefore, online, scroller, spaceId, threadId]);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !dialog.historyBefore || historical || olderFailed) return;
    let last = el.scrollTop;
    const onScroll = () => {
      if (el.scrollTop < last && el.scrollTop < 120) void loadOlder();
      last = el.scrollTop;
    };
    el.addEventListener("scroll", onScroll, {passive:true});
    return () => el.removeEventListener("scroll", onScroll);
  }, [dialog.historyBefore, historical, loadOlder, olderFailed, scroller]);
  const openLink = useCallback((url: string) => void api()?.openLink(url), []);
  const firstUnreadTarget = useMemo(
    () =>
      initialReadFloor !== null
        ? dialog.items.find(
            (x) => (x.kind === "user" || x.kind === "assistant") && x.seq !== undefined && x.seq > initialReadFloor,
          )
        : undefined,
    [dialog.items, initialReadFloor],
  );
  const feedEntryKeys = useMemo(
    () => feedEntries.map((e) => (e.kind === "tool-group" ? `tg-${e.id}` : `${e.item.kind}-${e.item.id}`)),
    [feedEntries],
  );
  const focusIndex = useMemo(() => {
    if (historical || !focusTarget) return null;
    const idx = feedEntries.findIndex(
      (e) => e.kind === "item" && (e.item.kind === "user" || e.item.kind === "assistant") && e.item.id === focusTarget.messageId,
    );
    return idx >= 0 ? idx : null;
  }, [feedEntries, focusTarget, historical]);
  const initialUnreadIndex = useMemo(() => {
    if (!firstUnreadTarget) return null;
    const idx = feedEntries.findIndex((e) => e.kind === "item" && e.item === firstUnreadTarget);
    return idx >= 0 ? idx : null;
  }, [feedEntries, firstUnreadTarget]);
  const virtual = useVirtualFeed({
    scrollerRef: scroller,
    itemKeys: feedEntryKeys,
    focusIndex,
    focusNonce: focusTarget?.nonce,
    initialAnchorIndex: initialUnreadIndex,
    resetKey: streamKey,
  });
  const visibleFeedEntries = virtual.virtualized ? feedEntries.slice(virtual.startIndex, virtual.endIndex) : feedEntries;
  const { highlightedMessageId, hasActiveFocus } = useMessageFocus(
    scroller,
    historical ? null : focusTarget,
    `${dialog.items.length}:${virtual.startIndex}:${virtual.endIndex}`,
    lenis,
  );

  useFollowFeed(scroller, lenis, virtual, dialog.items, focusTarget?.nonce, {
    key: streamKey, self: selfUserId, unread: initialUnreadIndex, historical: !!historical,
  });

  useLayoutEffect(() => {
    const saved = anchor.current;
    const el = scroller.current;
    if (!saved || !el || saved.before === dialog.historyBefore) return;
    const row = Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]")).find(node => node.dataset.messageId === saved.id);
    if (!row) return;
    const top = el.scrollTop + row.getBoundingClientRect().top - saved.top;
    if (lenis.current) lenis.current.scrollTo(top, { immediate: true });
    else el.scrollTop = top;
    anchor.current = null;
  }, [dialog.historyBefore, lenis, scroller, virtual.startIndex, virtual.endIndex]);

  const openReadersPopover = useCallback(
    (seq: number) => {
      let shouldFetch = false;
      setReadersState((curr) => {
        if (curr?.seq === seq) return null;
        shouldFetch = true;
        return { seq, loading: true, list: [] };
      });
      if (!shouldFetch) return;
      void api()
        ?.listThreadReaders?.({ spaceId, threadId, seq })
        .then((res) => {
          setReadersState((curr) =>
            curr?.seq === seq ? { seq, loading: false, list: res?.ok ? res.value : [] } : curr,
          );
        });
    },
    [spaceId, threadId],
  );

  useEffect(() => {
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

  const previousFirst = useRef<string | undefined>(undefined);
  useEffect(() => {
    const first = previousFirst.current;
    previousFirst.current = dialog.items[0]?.id;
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
      }
      return;
    }
    if (first && first !== previousFirst.current && dialog.items.some(it => it.id === first)) return;
    if (added > 0 && !hasActiveFocus && !historical && !isNearBottomRef.current) {
      const messages = dialog.items.slice(-added).filter((item) => item.kind === "user" || item.kind === "assistant");
      if (messages.length) setBelowUnread((n) => n + messages.length);
    }
  }, [dialog.items, hasActiveFocus, historical, initialReadFloor]);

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

  const references = useMemo(() => referenceIndex(agents, members ?? [], threads ?? [], spaces ?? [], t("Атлас")), [agents, members, threads, spaces, t]);

  const handleReviseWithAgent = useCallback(
    (docPath: string) => {
      if (isViewer) return;
      setDraftInsert({ docPath, nonce: ++draftInsertSeqRef.current });
    },
    [isViewer],
  );

  useEffect(() => {
    if (!reviseDoc || isViewer || lastReviseNonceRef.current === reviseDoc.nonce) return;
    lastReviseNonceRef.current = reviseDoc.nonce;
    setPreviewTarget({ path: reviseDoc.path });
    handleReviseWithAgent(reviseDoc.path);
  }, [handleReviseWithAgent, isViewer, reviseDoc]);

  return (
<MessageScope target={{spaceId,threadId}} self={selfUserId} viewer={isViewer}>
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
          <div className="chat-column mx-auto w-full max-w-chat space-y-4 px-6 py-6" data-testid="thread-column" data-virtualized={virtual.virtualized ? "true" : undefined}>
            {dialog.historyBefore && <div className="flex justify-center">
              <button type="button" data-testid="thread-load-older" disabled={!online || loadingOlder}
                className="rounded-full border border-border px-4 py-2 text-xs text-muted-foreground hover:bg-accent disabled:opacity-50"
                onClick={() => void loadOlder()}>
                {loadingOlder ? t("Загрузка…") : olderFailed ? t("Повторить") : t("Показать предыдущие")}
              </button>
            </div>}
            {virtual.virtualized ? <VirtualSpacer heightPx={virtual.topSpacerPx} position="top" /> : null}
            {visibleFeedEntries.map((entry) => {
              if (entry.kind === "tool-group") {
                const key = `tg-${entry.id}`;
                const node = <ToolActivityLine key={key} tools={entry.tools} testId="thread-tool" className="ms-11" />;
                return virtual.virtualized ? (
                  <VirtualFeedItem key={key} itemKey={key} onMeasure={virtual.measureItem}>
                    {node}
                  </VirtualFeedItem>
                ) : (
                  node
                );
              }
              const it = entry.item;
              const rowKey = `${it.kind}-${it.id}`;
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
              const rowNode = (
                <SpaceThreadRow
                  item={it}
                  spaceId={spaceId}
                  streamKey={streamKey}
                  isViewer={isViewer}
                  selfUserId={selfUserId}
                  effectiveOtherWatermark={effectiveOtherWatermark}
                  members={members}
                  references={references}
                  highlighted={highlightedMessageId === it.id}
                  readersForSeq={it.kind === "user" && it.seq && readersState?.seq === it.seq ? readersState : null}
                  task={it.kind === "task" ? dialog.tasks[it.id] : undefined}
                  approval={it.kind === "approval" ? dialog.approvals[it.id] : undefined}
                  indexStatus={it.kind === "tool" && it.artifact ? indexStatusByKey?.[contextIndexKey(it.artifact.path, spaceId)] : undefined}
                  quotaChecking={quotaChecking}
                  openLink={openLink}
                  openAttachment={openAttachment}
                  onOpenReference={onOpenReference}
                  onOpenCitation={handleOpenCitation}
                  onOpenReaders={openReadersPopover}
                  onCloseReaders={handleCloseReaders}
                  onOpenArtifact={handleOpenArtifact}
                  onSaveArtifact={handleSaveArtifact}
                  onInspectBuild={inspectBuild}
                  onCheckQuota={onCheckQuota}
                />
              );
              return virtual.virtualized ? (
                <VirtualFeedItem key={rowKey} itemKey={rowKey} onMeasure={virtual.measureItem}>
                  {divider}
                  {rowNode}
                </VirtualFeedItem>
              ) : (
                <Fragment key={rowKey}>
                  {divider}
                  {rowNode}
                </Fragment>
              );
            })}
            {virtual.virtualized ? <VirtualSpacer heightPx={virtual.bottomSpacerPx} position="bottom" /> : null}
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
                virtual.jumpToBottom();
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
        <SpaceThreadComposer
          spaceId={spaceId}
          spaceTitle={spaceTitle}
          threadId={threadId}
          threadTitle={threadTitle}
          threadTitleText={threadTitleText}
          streamKey={streamKey}
          selfUserId={selfUserId}
          online={online}
          canAttach={canAttach}
          dragging={dragging}
          spaces={spaces}
          agents={agents}
          references={references}
          threadAttachments={threadAttachments}
          fileMsg={fileMsg}
          indexStatusByKey={indexStatusByKey}
          contextsRefreshNonce={contextsRefreshNonce}
          quotaBlockedBy={quotaBlockedBy}
          quotaChecking={quotaChecking}
          draftInsert={draftInsert}
          onCheckQuota={onCheckQuota}
          onSetFileMsg={setFileMsg}
          onRemoveAttachment={onRemoveAttachment}
          onAttachDroppedFiles={attachDroppedFiles}
          onSent={onSent}
          onOpenContextsTab={onOpenContextsTab}
          onContextsChanged={onContextsChanged}
          onOpenContextFile={setPreviewTarget}
        />
      )}
      </>
      )}
      </div>
      {telegram && !previewTarget ? (
        <TelegramFragment key={telegram.sourceId + telegram.versionId} citation={telegram} space={spaceId} onClose={() => setTelegram(null)} />
      ) : previewTarget ? (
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
    </MessageScope>
  );
}
