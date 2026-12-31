import {readMeta,type MessageMeta} from "./interactions";
/**
 * Conversation feed model: shared between main (UI snapshot) and renderer (applying events).
 * Free of Node.js and Electron. State is server-authoritative (spec `conversation`); only the send status
 * of local user messages is client-side.
 */
import type { ApprovalRequest, StreamEvent, StreamSnapshot, TaskUpdate } from "@megabrain/contracts";
import {
  isHtmlPath,
  PAGE_PROGRESS_STEPS,
  type PageProgressChecks,
  type PageProgressEvent,
  type PageProgressPhase,
  type PageProgressReview,
  type PageProgressStep,
} from "./page-agent";
import type { ApprovalReason, CitationRef } from "./context.js";
import type { Artifact, HistoryCards } from "./space-files.js";
import type { MessageAuthor, ThreadMessageEvent } from "./spaces.js";
import type { QuotaExceededDetail, QuotaExceededEvent } from "./quotas.js";

export type UserMessageStatus = "sending" | "sent" | "failed";

export type DialogItem = MessageMeta & (
  | {
      readonly kind: "user";
      readonly id: string;
      readonly text: string;
      readonly status: UserMessageStatus;
      readonly attachments?: readonly string[];
      readonly author?: MessageAuthor;
      readonly ts?: string;
      readonly seq?: number;
    }
  | {
      readonly kind: "assistant";
      readonly id: string;
      readonly text: string;
      readonly final: boolean;
      readonly author?: MessageAuthor;
      readonly runId?: string;
      readonly citations?: readonly CitationRef[];
      readonly ts?: string;
      readonly seq?: number;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly tool: string;
      readonly summary?: string;
      readonly outcome?: "ok" | "failed" | "denied" | "rejected" | "cancelled";
      /** Artifact saved by the agent: card in the feed. */
      readonly artifact?: Artifact;
      readonly author?: MessageAuthor;
      readonly runId?: string;
    }
  | { readonly kind: "task"; readonly id: string }
  | { readonly kind: "notification"; readonly id: string; readonly title: string; readonly body: string; readonly link?: string }
  | { readonly kind: "approval"; readonly id: string }
  | {
      readonly kind: "page_progress";
      readonly id: string;
      readonly runId: string;
      readonly parentRunId: string;
      readonly phase: PageProgressPhase;
      readonly completedSteps: readonly PageProgressStep[];
      readonly thumbnailIteration?: number;
      readonly hoverThumbnail?: string;
      readonly history?: readonly { phase: PageProgressPhase; iteration: number; message: string }[];
      readonly iteration: number;
      readonly maxIterations: number;
      readonly message?: string;
      readonly checks?: PageProgressChecks;
      readonly plan?: PageProgressEvent["plan"];
      readonly behavior?: PageProgressEvent["behavior"];
      readonly review?: PageProgressReview;
      readonly thumbnail?: string;
      readonly collapsed?: boolean;
      readonly author?: MessageAuthor;
    }
  | {
      readonly kind: "quota_exceeded";
      readonly id: string;
      readonly quota: QuotaExceededDetail;
      readonly message?: string;
      readonly runId?: string;
    });

export type Approval = Omit<ApprovalRequest, "type" | "cursor"> & {
  readonly outcome?: "approved" | "rejected" | "withdrawn" | "expired";
  readonly reason?: ApprovalReason;
  readonly spaceId?: string;
  readonly spaceTitle?: string;
  readonly threadId?: string;
  readonly threadTitle?: string;
  readonly initiatedBy?: string;
  readonly expiresAt?: string;
};
export type Task = Omit<TaskUpdate, "type" | "cursor"> & { readonly author?: MessageAuthor; readonly initiatedBy?: string };

export interface DialogState {
  /** First loaded sequence, only while there is an earlier page. */
  readonly historyBefore?: number;
  readonly items: readonly DialogItem[];
  readonly tasks: Readonly<Record<string, Task>>;
  readonly approvals: Readonly<Record<string, Approval>>;
  readonly lastReadSeq?: number;
  readonly otherReadWatermark?: number;
}

/** Feed events: gateway stream events, snapshots, and local message statuses. */
export type DialogEvent =
  | import("./interactions").ReactionEvent
  | StreamEvent
  | ThreadMessageEvent
  | PageProgressEvent
  | QuotaExceededEvent
  | StreamSnapshot
  | { readonly type: "local.history"; readonly beforeSeq: number; readonly page: StreamSnapshot & { hasOlder?: boolean } }
  | {
      readonly type: "local.user";
      readonly addressedAgentIds?: string[];
      readonly id: string;
      readonly text: string;
      readonly status: UserMessageStatus;
      readonly attachments?: readonly string[];
      readonly author?: MessageAuthor;
      readonly ts?: string;
    }
  | { readonly type: "local.status"; readonly id: string; readonly status: UserMessageStatus }
  | { readonly type: "local.watermark"; readonly lastReadSeq?: number; readonly otherReadWatermark?: number };

export const emptyDialog = (): DialogState => ({ items: [], tasks: {}, approvals: {} });

const MAX_ITEMS = 2000;

function upsert(items: readonly DialogItem[], kind: DialogItem["kind"], id: string, make: (prev: DialogItem | undefined) => DialogItem): readonly DialogItem[] {
  const i = items.findIndex((x) => x.kind === kind && x.id === id);
  if (i === -1) {
    const next = [...items, make(undefined)];
    // A user may have explicitly paged back beyond the default retention window.
    return next.length > MAX_ITEMS && !items.some(it => (it.kind === "user" || it.kind === "assistant") && it.seq)
      ? next.slice(-MAX_ITEMS) : next;
  }
  const copy = [...items];
  copy[i] = make(items[i]);
  return copy;
}

function computeCompletedSteps(
  prev: Extract<DialogItem, { kind: "page_progress" }> | undefined,
  phase: PageProgressPhase,
  iteration: number,
): readonly PageProgressStep[] {
  if (phase === "done") return [...PAGE_PROGRESS_STEPS];
  if (phase === "analyze") return [];
  if (phase === "plan") return ["analyze"];
  if (phase === "generate") return ["analyze", "plan"];
  if (phase === "failed") return prev?.completedSteps ?? [];
  // Checks and scenarios can run in either order, and can repeat on the same build.
  const same = prev?.iteration === iteration ? prev : undefined;
  const completed: PageProgressStep[] = ["analyze", "plan", "generate"];
  if (phase !== "check" && same?.checks?.errors === 0) completed.push("check");
  if (phase !== "behavior" && same?.behavior && same.behavior.total === same.behavior.passed) completed.push("behavior");
  if (phase === "snapshot" && same?.review?.pass) completed.push("visual");
  return completed;
}

export function applyDialogEvent(s: DialogState, e: DialogEvent): DialogState {
  const authorOf = (raw: unknown): MessageAuthor | undefined => (raw as { author?: MessageAuthor } | null)?.author;
  const runIdOf = (raw: unknown): string | undefined => (raw as { runId?: string } | null)?.runId;

  switch (e.type) {
    case "message.reactions":
      return {...s,items:s.items.map(row=>{
        if(row.kind!=="assistant"&&row.kind!=="user")return row;
        if(row.id!==e.messageId&&!(row.kind==="assistant"&&row.runId===e.messageId))return row;
        if(e.conversationId&&row.originConversationId&&e.conversationId!==row.originConversationId)return row;
        if((row.reactions?.version??0)>=e.reactions.version)return row;
        return {...row,reactions:e.reactions};
      })};
    case "local.user":
      return {
        ...s,
        items: upsert(s.items, "user", e.id, () => ({
          kind: "user",
          id: e.id,
          text: e.text,
          status: e.status,
          ...(e.addressedAgentIds ? { addressedAgentIds: e.addressedAgentIds } : {}),
          ...(e.attachments?.length ? { attachments: e.attachments } : {}),
          ...(e.author ? { author: e.author } : {}),
          ...(e.ts ? { ts: e.ts } : {}),
        })),
      };
    case "local.status":
      return { ...s, items: s.items.map((x) => (x.kind === "user" && x.id === e.id ? { ...x, status: e.status } : x)) };
    case "local.watermark":
      return {
        ...s,
        ...(e.lastReadSeq !== undefined ? { lastReadSeq: Math.max(s.lastReadSeq ?? 0, e.lastReadSeq) } : {}),
        ...(e.otherReadWatermark !== undefined ? { otherReadWatermark: Math.max(s.otherReadWatermark ?? 0, e.otherReadWatermark) } : {}),
      };
    case "thread.message":
      // A late edit to a message outside the loaded window belongs on its own page.
      if (s.historyBefore && e.seq && e.seq < s.historyBefore) return s;
      return {
        ...s,
        items: upsert(s.items, "user", e.messageId, (p) => {
          const prev = p as Extract<DialogItem, { kind: "user" }> | undefined;
          if(prev && (prev.revision??1)>(e.revision??1))return prev;
          const seq = e.seq ?? prev?.seq;
          const ts = e.ts ?? prev?.ts;
          return {
            kind: "user",
            id: e.messageId,
            ...readMeta(e),
            ...(prev?.reactions && prev.reactions.version>(e.reactions?.version??0)?{reactions:prev.reactions}:{}),
            text: e.text,
            status: "sent",
            author: e.author,
            ...(e.attachments?.length ? { attachments: e.attachments } : {}),
            ...(ts ? { ts } : {}),
            ...(seq ? { seq } : {}),
          };
        }),
      };
    case "assistant.delta": {
      const author = authorOf(e);
      const runId = runIdOf(e);
      return {
        ...s,
        items: upsert(s.items, "assistant", e.responseId, (p) => {
          const prev = p as Extract<DialogItem, { kind: "assistant" }> | undefined;
          // Final response has already arrived — late chunks must not corrupt it.
          if (prev?.final) return prev;
          const nextAuthor = author ?? prev?.author;
          const nextRunId = runId ?? prev?.runId;
          return {
            kind: "assistant",
            id: e.responseId,
            text: (prev?.text ?? "") + e.text,
            final: false,
            ...(nextAuthor ? { author: nextAuthor } : {}),
            ...(nextRunId ? { runId: nextRunId } : {}),
          };
        }),
      };
    }
    case "assistant.reset": {
      const author = authorOf(e);
      const runId = runIdOf(e);
      // Server retried the model call: accumulated text is cleared and chunks will arrive anew.
      return {
        ...s,
        items: upsert(s.items, "assistant", e.responseId, (p) => {
          const prev = p as Extract<DialogItem, { kind: "assistant" }> | undefined;
          const nextAuthor = author ?? prev?.author;
          const nextRunId = runId ?? prev?.runId;
          return {
            kind: "assistant",
            id: e.responseId,
            text: "",
            final: false,
            ...(nextAuthor ? { author: nextAuthor } : {}),
            ...(nextRunId ? { runId: nextRunId } : {}),
          };
        }),
      };
    }
    case "assistant.message": {
      const author = authorOf(e);
      const runId = runIdOf(e);
      const ext = e as { seq?: number; ts?: string; citations?: readonly CitationRef[] };
      const citations = ext.citations?.length ? ext.citations : undefined;
      const hasExact = s.items.some((x) => x.kind === "assistant" && x.id === e.responseId);
      if (!hasExact && runId) {
        const matchIdx = s.items.findLastIndex(
          (x): x is Extract<DialogItem, { kind: "assistant" }> =>
            x.kind === "assistant" && x.runId === runId && (!x.final || x.text === e.text),
        );
        if (matchIdx !== -1) {
          const prev = s.items[matchIdx] as Extract<DialogItem, { kind: "assistant" }>;
          const copy = [...s.items];
          const nextAuthor = author ?? prev.author;
          const nextCitations = citations ?? prev.citations;
          copy[matchIdx] = {
            kind: "assistant",
            id: prev.id,
            text: e.text,
            final: true,
            ...(nextAuthor ? { author: nextAuthor } : {}),
            runId,
            ...(nextCitations ? { citations: nextCitations } : {}),
            ...(ext.ts ? { ts: ext.ts } : {}),
            ...(ext.seq ? { seq: ext.seq } : {}),
          };
          return { ...s, items: copy };
        }
      }
      return {
        ...s,
        items: upsert(s.items, "assistant", e.responseId, (p) => {
          const prev = p as Extract<DialogItem, { kind: "assistant" }> | undefined;
          const nextAuthor = author ?? prev?.author;
          const nextRunId = runId ?? prev?.runId;
          const nextCitations = citations ?? prev?.citations;
          const nextTs = ext.ts ?? prev?.ts;
          const nextSeq = ext.seq ?? prev?.seq;
          return {
            kind: "assistant",
            id: e.responseId,
            ...(prev?.reactions?{reactions:prev.reactions}:{}),
            text: e.text,
            final: true,
            ...(nextAuthor ? { author: nextAuthor } : {}),
            ...(nextRunId ? { runId: nextRunId } : {}),
            ...(nextCitations ? { citations: nextCitations } : {}),
            ...(nextTs ? { ts: nextTs } : {}),
            ...(nextSeq ? { seq: nextSeq } : {}),
          };
        }),
      };
    }
    case "tool.started": {
      const author = authorOf(e);
      const runId = runIdOf(e);
      const id = runId ? JSON.stringify([runId, e.toolCallId]) : e.toolCallId;
      return {
        ...s,
        items: upsert(s.items, "tool", id, () => ({
          kind: "tool",
          id,
          tool: e.tool,
          ...(e.summary ? { summary: e.summary } : {}),
          ...(author ? { author } : {}),
          ...(runId ? { runId } : {}),
        })),
      };
    }
    case "page.progress": {
      const thumb = typeof e.thumbnail === "string" ? e.thumbnail : e.thumbnail?.path;
      const hasMatchingArtifact =
        e.phase === "done" &&
        s.items.some(
          (x) =>
            x.kind === "tool" &&
            x.outcome === "ok" &&
            x.artifact !== undefined &&
            (x.artifact.page !== undefined || isHtmlPath(x.artifact.path)) &&
            (!x.runId || x.runId === e.runId || x.runId === e.parentRunId),
        );
      return {
        ...s,
        items: upsert(s.items, "page_progress", e.runId, (p) => {
          const prev = p as Extract<DialogItem, { kind: "page_progress" }> | undefined;
          const newIter = prev !== undefined && e.iteration > prev.iteration;
          const completedSteps = computeCompletedSteps(prev, e.phase, e.iteration);
          const nextMessage = e.message !== undefined ? e.message : newIter ? undefined : prev?.message;
          const changed = newIter || e.phase === "generate";
          const nextChecks = e.checks ?? (changed || e.phase === "check" ? undefined : prev?.checks);
          const nextPlan = e.plan ?? prev?.plan;
          const nextBehavior = e.behavior ?? (changed || e.phase === "behavior" ? undefined : prev?.behavior);
          const nextReview = e.review ?? (changed || e.phase === "behavior" || e.phase === "check" ? undefined : prev?.review);
          const pageThumb = e.phase === "behavior" ? undefined : thumb;
          const nextThumb = pageThumb ?? prev?.thumbnail;
          const hoverThumb = e.phase === "behavior" ? thumb : changed ? undefined : prev?.hoverThumbnail;
          const history = prev?.history ?? [];
          const last = history[history.length - 1];
          const append = e.message && (last?.phase !== e.phase || last.iteration !== e.iteration || last.message !== e.message);
          const nextAuthor = e.author ?? prev?.author;
          const nextCollapsed = e.phase === "failed" ? false : hasMatchingArtifact ? true : prev?.collapsed;
          return {
            kind: "page_progress",
            id: e.runId,
            runId: e.runId,
            parentRunId: e.parentRunId,
            phase: e.phase,
            completedSteps,
            iteration: e.iteration,
            maxIterations: e.maxIterations,
            ...(nextMessage !== undefined ? { message: nextMessage } : {}),
            ...(nextPlan ? { plan: nextPlan } : {}),
            ...(nextBehavior ? { behavior: nextBehavior } : {}),
            ...(nextChecks !== undefined ? { checks: nextChecks } : {}),
            ...(nextReview !== undefined ? { review: nextReview } : {}),
            history: append ? [...history.slice(-79), { phase: e.phase, iteration: e.iteration, message: e.message! }] : history,
            ...(nextThumb !== undefined ? { thumbnail: nextThumb, thumbnailIteration: pageThumb ? e.iteration : prev?.thumbnailIteration } : {}),
            ...(hoverThumb ? { hoverThumbnail: hoverThumb } : {}),
            ...(nextCollapsed !== undefined ? { collapsed: nextCollapsed } : {}),
            ...(nextAuthor !== undefined ? { author: nextAuthor } : {}),
          };
        }),
      };
    }
    case "tool.finished": {
      const artifact = (e as { artifact?: Artifact }).artifact;
      const author = authorOf(e);
      const runId = runIdOf(e);
      const id = runId ? JSON.stringify([runId, e.toolCallId]) : e.toolCallId;
      let nextItems = upsert(s.items, "tool", id, (p) => {
        const prev = p as Extract<DialogItem, { kind: "tool" }> | undefined;
        const nextAuthor = author ?? prev?.author;
        const nextRunId = runId ?? prev?.runId;
        return {
          ...(prev ?? { kind: "tool", id, tool: e.tool }),
          outcome: e.outcome,
          ...(artifact ? { artifact } : {}),
          ...(nextAuthor ? { author: nextAuthor } : {}),
          ...(nextRunId ? { runId: nextRunId } : {}),
        };
      });
      if (e.outcome === "ok" && artifact && (artifact.page || isHtmlPath(artifact.path))) {
        nextItems = nextItems.map((x) => {
          if (x.kind !== "page_progress" || x.phase === "failed") return x;
          const matchesRun = !runId || x.runId === runId || x.parentRunId === runId;
          if (x.phase === "done" || matchesRun) return { ...x, collapsed: true };
          return x;
        });
      }
      return { ...s, items: nextItems };
    }
    case "approval.request": {
      const { type: _t, cursor: _c, ...a } = e;
      return { ...s, approvals: { ...s.approvals, [e.requestId]: a as Approval }, items: upsert(s.items, "approval", e.requestId, () => ({ kind: "approval", id: e.requestId })) };
    }
    case "approval.resolved": {
      const prev = s.approvals[e.requestId];
      if (!prev) return s;
      return { ...s, approvals: { ...s.approvals, [e.requestId]: { ...prev, args: {}, outcome: e.outcome } } };
    }
    case "task.update": {
      const { type: _t, cursor: _c, ...t } = e;
      const items = s.items.some((x) => x.kind === "task" && x.id === e.taskId) ? s.items : [...s.items, { kind: "task" as const, id: e.taskId }];
      return { ...s, tasks: { ...s.tasks, [e.taskId]: t }, items };
    }
    case "notification":
      return {
        ...s,
        items: upsert(s.items, "notification", e.notificationId, () => ({
          kind: "notification",
          id: e.notificationId,
          title: e.title,
          body: e.body,
          ...(e.link ? { link: e.link } : {}),
        })),
      };
    case "quota.exceeded":
      return {
        ...s,
        items: upsert(s.items, "quota_exceeded", e.cursor, () => ({
          kind: "quota_exceeded",
          id: e.cursor,
          quota: e.quota,
          ...(e.message ? { message: e.message } : {}),
          ...(e.runId ? { runId: e.runId } : {}),
        })),
      };
    case "local.history": {
      if (s.historyBefore !== e.beforeSeq) return s;
      const older = applyDialogEvent(emptyDialog(), e.page);
      const keys = new Set(s.items.map(it => it.kind + ":" + it.id));
      const added = older.items.filter(it => !keys.has(it.kind + ":" + it.id));
      const {historyBefore: _, ...live} = s;
      return { ...live, items: [...added, ...s.items],
        ...(older.historyBefore && older.historyBefore < e.beforeSeq ? {historyBefore: older.historyBefore} : {}) };
    }
    case "stream.snapshot": {
      // Snapshot replaces the displayed conversation, pending approvals, and task statuses (spec "Conversation snapshot received").
      const snapExt = e as { hasOlder?: boolean; artifacts?: HistoryCards; lastReadSeq?: number; otherReadWatermark?: number };
      const items: DialogItem[] = e.messages.map((m) => {
        const ext = m as { attachments?: string[]; author?: MessageAuthor; runId?: string; citations?: readonly CitationRef[]; ts?: string; seq?: number };
        return m.role === "user"
          ? {
              kind: "user",
              ...readMeta(m),
              id: m.id,
              text: m.text,
              status: "sent",
              ...(ext.attachments ? { attachments: ext.attachments } : {}),
              ...(ext.author ? { author: ext.author } : {}),
              ...(ext.ts ? { ts: ext.ts } : {}),
              ...(ext.seq ? { seq: ext.seq } : {}),
            }
          : {
              kind: "assistant",
              ...readMeta(m),
              id: m.id,
              text: m.text,
              final: true,
              ...(ext.author ? { author: ext.author } : {}),
              ...(ext.runId ? { runId: ext.runId } : {}),
              ...(ext.citations?.length ? { citations: ext.citations } : {}),
              ...(ext.ts ? { ts: ext.ts } : {}),
              ...(ext.seq ? { seq: ext.seq } : {}),
            };
      });
      const first = items[0];
      const before = snapExt.hasOlder && (first?.kind === "user" || first?.kind === "assistant") ? first.seq : undefined;
      if (snapExt.hasOlder !== undefined) {
        for (const card of snapExt.artifacts ?? []) {
          const at = items.findIndex(it => it.kind === "assistant" && it.runId === card.runId);
          items.splice(at === -1 ? items.length : at, 0, {
            ...card, kind: "tool", id: JSON.stringify([card.runId, card.toolCallId]),
          });
        }
        // A local message may have been submitted while the first page was in flight.
        for (const it of s.items) {
          if (it.kind === "user" && it.status !== "sent" && !items.some(row => row.kind === "user" && row.id === it.id)) items.push(it);
        }
      }
      const approvals: Record<string, Approval> = {};
      for (const a of e.pendingApprovals) {
        approvals[a.requestId] = a as Approval;
        items.push({ kind: "approval", id: a.requestId });
      }
      const tasks: Record<string, Task> = {};
      for (const t of e.tasks) {
        tasks[t.taskId] = t;
        items.push({ kind: "task", id: t.taskId });
      }
      return {
        items,
        tasks,
        approvals,
        ...(before ? { historyBefore: before } : {}),
        ...(snapExt.lastReadSeq !== undefined ? { lastReadSeq: snapExt.lastReadSeq } : {}),
        ...(snapExt.otherReadWatermark !== undefined ? { otherReadWatermark: snapExt.otherReadWatermark } : {}),
      };
    }
  }
}

/** Approval requests awaiting a decision. */
export const pendingApprovals = (s: DialogState): Approval[] => Object.values(s.approvals).filter((a) => a.outcome === undefined);
