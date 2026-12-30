import { useState } from "react";
import { CornerUpLeft, Copy, Pencil, ChevronLeft, ChevronRight } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { Revision } from "../../src/shared/interactions";
import { ReactionButton } from "./message-reactions";
import { messageRef, useActions, type ToolbarProps } from "./message-actions";

function jump(el: HTMLElement, id: string) {
  const rows = el.closest(".preview-split")?.querySelectorAll<HTMLElement>("[data-message-id]");
  const node = Array.from(rows ?? []).find((n) => n.dataset.messageId === id || n.dataset.sourceId === id);
  node?.scrollIntoView({ block: "center", behavior: "smooth" });
  node?.animate?.([{ backgroundColor: "rgba(245,158,11,.28)" }, { backgroundColor: "transparent" }], { duration: 1700 });
}
export default function MessageActions({ item, header, tail }: ToolbarProps) {
  const t = useT(),
    c = useActions();
  const [edit, setEdit] = useState<{ text: string; revision: number }>();
  const [history, show] = useState<Revision[]>();
  if (!c || (item.kind === "user" ? item.status !== "sent" : !item.final))
    return (
      <>
        {header}
        {tail}
      </>
    );
  const ref = messageRef(item, !!c.target),
    v = item.variant;
  const own = item.kind === "user" && (!c.target || (!!c.self && item.author?.id === c.self));
  const quote = item.replyTo;
  const save = async (op: "edit" | "fork") => {
    if (!edit?.text.trim()) return;
    if (await c.run({ ...ref, op, text: edit.text.trim(), revision: edit.revision }, item)) {
      setEdit(undefined);
      show(undefined);
    }
  };
  const cls = "inline-flex items-center gap-1 rounded-md p-1 hover:bg-background hover:text-foreground disabled:opacity-40";
  return (
    <>
      <div
        data-testid="message-heading"
        className={`flex min-w-0 items-center gap-1 text-xs text-muted-foreground ${!header && !v && !quote && !item.editedAt && !edit ? "float-end ms-2 mt-0.5" : ""}`}
      >
        {header}
        {v && (
          <>
            <button
              type="button"
              className={cls}
              aria-label={t("Предыдущий вариант")}
              disabled={!v.index || c.busy}
              onClick={() => void c.run({ ...ref, op: "select", index: v.index - 1 }, item)}
            >
              <ChevronLeft size={15} />
            </button>
            <span className="tabular-nums">
              {v.index + 1} / {v.count}
            </span>
            <button
              type="button"
              className={cls}
              aria-label={t("Следующий вариант")}
              disabled={v.index + 1 >= v.count || c.busy}
              onClick={() => void c.run({ ...ref, op: "select", index: v.index + 1 }, item)}
            >
              <ChevronRight size={15} />
            </button>
          </>
        )}
        {item.editedAt && (
          <button
            type="button"
            className={cls}
            title={new Date(item.editedAt).toLocaleString()}
            onClick={async () => show(history ? undefined : (await c.run({ ...ref, op: "history" }, item))?.history)}
          >
            {t("изменено")}
          </button>
        )}
        <div className="ms-auto flex shrink-0 items-center gap-1">
          <div className="message-actions">
            <ReactionButton item={item} />
            {!c.viewer && (
              <button
                type="button"
                className={cls}
                title={t("Ответить")}
                aria-label={t("Ответить")}
                onClick={(e) => {
                  c.choose(item);
                  e.currentTarget.closest(".preview-split")?.querySelector<HTMLTextAreaElement>(".chat-composer textarea")?.focus();
                }}
              >
                <CornerUpLeft size={15} />
              </button>
            )}
            <button type="button" className={cls} title={t("Копировать")} aria-label={t("Копировать")} onClick={() => void navigator.clipboard.writeText(item.text)}>
              <Copy size={14} />
            </button>
            {own && !c.viewer && (
              <button
                type="button"
                className={cls}
                data-edit-message
                title={t("Редактировать")}
                aria-label={t("Редактировать")}
                onClick={() => setEdit({ text: item.text, revision: ref.revision })}
              >
                <Pencil size={14} />
              </button>
            )}
          </div>
          {item.ts && Number.isFinite(Date.parse(item.ts)) && (
            <time className="whitespace-nowrap text-[11px] tabular-nums" dateTime={item.ts}>
              {new Date(item.ts).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}
            </time>
          )}
          {tail}
        </div>
      </div>
      {quote && (
        <button
          type="button"
          onClick={(e) => jump(e.currentTarget, quote.messageId)}
          className="mb-2 block w-full min-w-0 rounded-md border-s-2 border-brand bg-background/40 px-3 py-1 text-start text-sm"
        >
          <strong>{quote.agentId === "harness" ? t("Атлас") : quote.author}</strong>
          <span className="line-clamp-2 whitespace-pre-wrap text-muted-foreground">{quote.text}</span>
        </button>
      )}
      {history && (
        <ol className="my-2 max-h-52 overflow-auto text-sm">
          {history.map((r) => (
            <li key={r.revision} className="whitespace-pre-wrap border-b border-border py-1">
              <b>
                #{r.revision} {r.editedAt && new Date(r.editedAt).toLocaleString()}
              </b>
              <br />
              {r.text}
            </li>
          ))}
        </ol>
      )}
      {edit && (
        <div className="my-2 min-w-56">
          <textarea
            autoFocus
            aria-label={t("Редактировать")}
            rows={Math.min(10, Math.max(2, edit.text.split("\n").length))}
            value={edit.text}
            onChange={(e) => setEdit({ ...edit, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.stopPropagation();
                setEdit(undefined);
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void save("edit");
              }
            }}
            className="block w-full resize-y rounded-lg border border-border bg-background p-2 text-base"
          />
          <div className="mt-2 flex flex-wrap justify-end gap-2 text-sm">
            <button type="button" className={cls} onClick={() => setEdit(undefined)}>
              {t("Отмена")}
            </button>
            <button type="button" className={cls} disabled={c.busy || !edit.text.trim()} onClick={() => void save("edit")}>
              {t("Сохранить")}
            </button>
            {!c.target && (
              <button type="button" className="rounded-lg bg-primary px-2 py-1 text-primary-foreground" disabled={c.busy || !edit.text.trim()} onClick={() => void save("fork")}>
                {t("Новый ответ в ветке")}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
