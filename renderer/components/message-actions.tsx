import { lazy, Suspense, useEffect, createContext, useContext, useState, useRef, type ReactNode } from "react";
import { CornerUpLeft, X } from "lucide-react";
import type { DialogItem } from "../../src/shared/dialog";
import type { ActionInput, Revision } from "../../src/shared/interactions";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";

export type Row = Extract<DialogItem, { kind: "user" | "assistant" }>;
type Action = ActionInput["action"];
type Scope = { target?: ActionInput["target"]; viewer?: boolean; self?: string };
type Controls = Scope & {
  reply?: Row;
  choose: (item?: Row) => void;
  busy: boolean;
  run: (action: Action, source?: Row) => Promise<{ history?: Revision[] } | undefined>;
  error: string;
  dismiss: () => void;
};
const Context = createContext<Controls | null>(null);
export const useActions = () => useContext(Context);
export function messageRef(item: Row, thread: boolean) {
  return { messageId: thread && item.kind === "assistant" && item.runId ? item.runId : item.id, revision: item.revision ?? 1 };
}
export function MessageScope({ children, ...scope }: Scope & { children: ReactNode }) {
  const t = useT();
  const [reply, choose] = useState<Row>();
  useEffect(() => {
    choose(undefined);
    notify("");
  }, [scope.target?.spaceId, scope.target?.threadId]);
  const [error, notify] = useState("");
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  async function run(action: Action, source?: Row) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    notify("");
    try {
      const result = await api()?.messageAction?.({ action, originConversationId: (source ?? reply)?.originConversationId, ...(scope.target ? { target: scope.target } : {}) });
      if (result?.ok && !result.value.error) return result.value;
      const code = result?.ok ? result.value.error : result?.error.code;
      notify(
        code === "busy"
          ? t("Дождитесь ответа помощника.")
          : code === "forbidden"
            ? t("Недостаточно прав.")
            : code === "conflict" || code === "not_found"
              ? t("Сообщение изменилось. Откройте его заново.")
              : t("Не удалось выполнить действие."),
      );
    } catch {
      notify(t("Не удалось выполнить действие."));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return <Context.Provider value={{ ...scope, reply, choose, run, busy, error, dismiss: () => notify("") }}>{children}</Context.Provider>;
}

export function ReplyBar() {
  const c = useActions(),
    t = useT();
  if (!c) return null;
  const row = c.reply;
  return (
    <>
      {c.error && (
        <div role="alert" className="flex items-center justify-between gap-2 px-2 py-1 text-sm text-danger">
          {c.error}
          <button type="button" aria-label={t("Закрыть")} onClick={c.dismiss}>
            <X size={16} />
          </button>
        </div>
      )}
      {row && (
        <div className="mb-2 flex items-center gap-3 rounded-xl bg-secondary px-3 py-2 text-sm">
          <CornerUpLeft size={16} />
          <div className="min-w-0 flex-1 border-s-2 border-brand ps-3">
            <strong>{row.kind === "assistant" && (!row.author?.id || row.author.id === "harness") ? t("Атлас") : row.author?.name ?? t("Вы")}</strong>
            <div className="truncate text-muted-foreground">{row.text}</div>
          </div>
          <button type="button" aria-label={t("Отменить ответ")} onClick={() => c.choose()}>
            <X size={16} />
          </button>
        </div>
      )}
    </>
  );
}
export function useMessageKeys() {
  const c = useActions();
  return (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!c || e.nativeEvent.isComposing) return;
    if (e.key === "Escape" && c.reply) {
      e.preventDefault();
      e.stopPropagation();
      c.choose();
    }
    if (e.key === "ArrowUp" && !e.currentTarget.value && !c.reply) {
      const buttons = e.currentTarget.closest(".preview-split")?.querySelectorAll<HTMLButtonElement>("[data-edit-message]");
      if (buttons?.length) {
        e.preventDefault();
        e.stopPropagation();
        buttons[buttons.length - 1]?.click();
      }
    }
  };
}
const LazyActions = lazy(() => import("./message-toolbar"));
export type ToolbarProps = { item: Row; header?: ReactNode; tail?: ReactNode };
const Counts = lazy(() => import("./message-reactions"));
export function ReactionCounts({ item }: { item: Row }) {
  return item.reactions?.items.length ? (
    <Suspense fallback={null}>
      <Counts item={item} />
    </Suspense>
  ) : null;
}
export function MessageActions(props: ToolbarProps) {
  return (
    <Suspense fallback={<div className="flex items-center gap-1 text-xs">{props.header}{props.tail}</div>}>
      <LazyActions {...props} />
    </Suspense>
  );
}
