/**
 * Модель ленты диалога: одна и та же в main (снимок для интерфейса) и в renderer (применение событий).
 * Без Node.js и Electron. Состояние определяет сервер (спека `conversation`), локальны только статусы
 * отправки собственных реплик.
 */
import type { ApprovalRequest, StreamEvent, StreamSnapshot, TaskUpdate } from "@megabrain/contracts";
import type { Artifact } from "./space-files.js";
import type { MessageAuthor, ThreadMessageEvent } from "./spaces.js";

export type UserMessageStatus = "sending" | "sent" | "failed";

export type DialogItem =
  | {
      readonly kind: "user";
      readonly id: string;
      readonly text: string;
      readonly status: UserMessageStatus;
      readonly attachments?: readonly string[];
      readonly author?: MessageAuthor;
      readonly ts?: string;
    }
  | {
      readonly kind: "assistant";
      readonly id: string;
      readonly text: string;
      readonly final: boolean;
      readonly author?: MessageAuthor;
      readonly runId?: string;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly tool: string;
      readonly summary?: string;
      readonly outcome?: "ok" | "failed" | "denied" | "rejected" | "cancelled";
      /** Сохранённый агентом артефакт: карточка в ленте. */
      readonly artifact?: Artifact;
      readonly author?: MessageAuthor;
      readonly runId?: string;
    }
  | { readonly kind: "task"; readonly id: string }
  | { readonly kind: "notification"; readonly id: string; readonly title: string; readonly body: string; readonly link?: string }
  | { readonly kind: "approval"; readonly id: string };

export type Approval = Omit<ApprovalRequest, "type" | "cursor"> & {
  readonly outcome?: "approved" | "rejected" | "withdrawn" | "expired";
  readonly spaceId?: string;
  readonly spaceTitle?: string;
  readonly threadId?: string;
  readonly threadTitle?: string;
  readonly initiatedBy?: string;
};
export type Task = Omit<TaskUpdate, "type" | "cursor">;

export interface DialogState {
  readonly items: readonly DialogItem[];
  readonly tasks: Readonly<Record<string, Task>>;
  readonly approvals: Readonly<Record<string, Approval>>;
}

/** События ленты: события потока шлюза, снимок и локальные статусы реплик. */
export type DialogEvent =
  | StreamEvent
  | ThreadMessageEvent
  | StreamSnapshot
  | {
      readonly type: "local.user";
      readonly id: string;
      readonly text: string;
      readonly status: UserMessageStatus;
      readonly attachments?: readonly string[];
      readonly author?: MessageAuthor;
    }
  | { readonly type: "local.status"; readonly id: string; readonly status: UserMessageStatus };

export const emptyDialog = (): DialogState => ({ items: [], tasks: {}, approvals: {} });

const MAX_ITEMS = 2000;

function upsert(items: readonly DialogItem[], kind: DialogItem["kind"], id: string, make: (prev: DialogItem | undefined) => DialogItem): readonly DialogItem[] {
  const i = items.findIndex((x) => x.kind === kind && x.id === id);
  if (i === -1) return [...items, make(undefined)].slice(-MAX_ITEMS);
  const copy = [...items];
  copy[i] = make(items[i]);
  return copy;
}

export function applyDialogEvent(s: DialogState, e: DialogEvent): DialogState {
  const authorOf = (raw: unknown): MessageAuthor | undefined => (raw as { author?: MessageAuthor } | null)?.author;
  const runIdOf = (raw: unknown): string | undefined => (raw as { runId?: string } | null)?.runId;

  switch (e.type) {
    case "local.user":
      return {
        ...s,
        items: upsert(s.items, "user", e.id, () => ({
          kind: "user",
          id: e.id,
          text: e.text,
          status: e.status,
          ...(e.attachments?.length ? { attachments: e.attachments } : {}),
          ...(e.author ? { author: e.author } : {}),
        })),
      };
    case "local.status":
      return { ...s, items: s.items.map((x) => (x.kind === "user" && x.id === e.id ? { ...x, status: e.status } : x)) };
    case "thread.message":
      return {
        ...s,
        items: upsert(s.items, "user", e.messageId, () => ({
          kind: "user",
          id: e.messageId,
          text: e.text,
          status: "sent",
          author: e.author,
          ...(e.attachments?.length ? { attachments: e.attachments } : {}),
        })),
      };
    case "assistant.delta": {
      const author = authorOf(e);
      const runId = runIdOf(e);
      return {
        ...s,
        items: upsert(s.items, "assistant", e.responseId, (p) => {
          const prev = p as Extract<DialogItem, { kind: "assistant" }> | undefined;
          // Окончательный ответ уже пришёл — запоздавшие фрагменты его не портят.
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
      // Сервер повторил вызов модели: накопленный текст убирается, фрагменты придут заново.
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
          copy[matchIdx] = {
            kind: "assistant",
            id: prev.id,
            text: e.text,
            final: true,
            ...(nextAuthor ? { author: nextAuthor } : {}),
            runId,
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
          return {
            kind: "assistant",
            id: e.responseId,
            text: e.text,
            final: true,
            ...(nextAuthor ? { author: nextAuthor } : {}),
            ...(nextRunId ? { runId: nextRunId } : {}),
          };
        }),
      };
    }
    case "tool.started": {
      const author = authorOf(e);
      const runId = runIdOf(e);
      return {
        ...s,
        items: upsert(s.items, "tool", e.toolCallId, () => ({
          kind: "tool",
          id: e.toolCallId,
          tool: e.tool,
          ...(e.summary ? { summary: e.summary } : {}),
          ...(author ? { author } : {}),
          ...(runId ? { runId } : {}),
        })),
      };
    }
    case "tool.finished": {
      const artifact = (e as { artifact?: Artifact }).artifact;
      const author = authorOf(e);
      const runId = runIdOf(e);
      return {
        ...s,
        items: upsert(s.items, "tool", e.toolCallId, (p) => {
          const prev = p as Extract<DialogItem, { kind: "tool" }> | undefined;
          const nextAuthor = author ?? prev?.author;
          const nextRunId = runId ?? prev?.runId;
          return {
            ...(prev ?? { kind: "tool", id: e.toolCallId, tool: e.tool }),
            outcome: e.outcome,
            ...(artifact ? { artifact } : {}),
            ...(nextAuthor ? { author: nextAuthor } : {}),
            ...(nextRunId ? { runId: nextRunId } : {}),
          };
        }),
      };
    }
    case "approval.request": {
      const { type: _t, cursor: _c, ...a } = e;
      return { ...s, approvals: { ...s.approvals, [e.requestId]: a as Approval }, items: upsert(s.items, "approval", e.requestId, () => ({ kind: "approval", id: e.requestId })) };
    }
    case "approval.resolved": {
      const prev = s.approvals[e.requestId];
      if (!prev) return s;
      return { ...s, approvals: { ...s.approvals, [e.requestId]: { ...prev, outcome: e.outcome } } };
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
    case "stream.snapshot": {
      // Снимок заменяет показанный диалог, ожидающие согласования и статусы задач (спека «Получен снимок диалога»).
      const items: DialogItem[] = e.messages.map((m) => {
        const ext = m as { attachments?: string[]; author?: MessageAuthor; runId?: string; ts?: string };
        return m.role === "user"
          ? {
              kind: "user",
              id: m.id,
              text: m.text,
              status: "sent",
              ...(ext.attachments ? { attachments: ext.attachments } : {}),
              ...(ext.author ? { author: ext.author } : {}),
              ...(ext.ts ? { ts: ext.ts } : {}),
            }
          : {
              kind: "assistant",
              id: m.id,
              text: m.text,
              final: true,
              ...(ext.author ? { author: ext.author } : {}),
              ...(ext.runId ? { runId: ext.runId } : {}),
            };
      });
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
      return { items, tasks, approvals };
    }
  }
}

/** Ожидающие решения запросы согласования. */
export const pendingApprovals = (s: DialogState): Approval[] => Object.values(s.approvals).filter((a) => a.outcome === undefined);
