"use client";

import { useCallback, useEffect, useState } from "react";
import { MessageSquare, Plus } from "lucide-react";
import { api, type ConversationList } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SpiralMark } from "@/components/ui/spring-logo";

/** Когда была последняя реплика: время для сегодняшних, иначе дата. */
function when(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(locale, { day: "numeric", month: "short" });
}

/** Диалоги в боковой панели: новый диалог и возврат к прежним (спека `conversation`, «Прежние диалоги»). */
export function ConversationsNav({ online, onOpen }: { online: boolean; onOpen: () => void }) {
  const { t, locale } = useI18n();
  const [list, setList] = useState<ConversationList | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(() => {
    void api()
      ?.listConversations()
      .then((r) => {
        if (r.ok) setList(r.value);
      });
  }, []);
  useEffect(() => {
    if (online) load();
  }, [online, load]);
  // Список обновляется при смене диалога (здесь или на другом устройстве) и после ответа: меняются название и порядок.
  useEffect(
    () =>
      api()?.onEvent((e) => {
        if (e.kind === "conversations" || (e.kind === "dialog" && e.event.type === "assistant.message")) load();
      }),
    [load],
  );

  const go = (conversationId?: string) => {
    if (busy) return;
    setBusy(conversationId ?? "new");
    setMsg(null);
    void api()
      ?.switchConversation(conversationId)
      .then((r) => {
        setBusy(null);
        if (r.ok) {
          onOpen();
          load();
        } else {
          setMsg(r.error.code === "conflict" ? t("Дождитесь ответа помощника, затем переключайтесь.") : t("Не удалось переключить диалог."));
        }
      });
  };

  const items = list?.conversations.filter((c) => c.messageCount > 0 || c.id === list.currentId) ?? [];
  return (
    <div data-testid="conversations">
      <div className="flex items-center justify-between px-3 pb-1">
        <p className="text-xs text-muted-foreground">{t("Диалоги")}</p>
        <button
          type="button"
          onClick={() => go()}
          disabled={!online || busy !== null}
          data-testid="conversation-new"
          title={t("Новый диалог")}
          aria-label={t("Новый диалог")}
          className="rounded-full p-1 text-muted-foreground transition-[background-color,color,transform] duration-500 hover:rotate-90 hover:bg-white hover:text-black disabled:pointer-events-none disabled:opacity-40"
        >
          {busy === "new" ? <SpiralMark spin className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
        </button>
      </div>
      {items.map((c) => {
        const current = c.id === list?.currentId;
        return (
          <button
            key={c.id}
            type="button"
            onClick={() => (current ? onOpen() : go(c.id))}
            disabled={!online && !current}
            data-testid="conversation"
            data-current={current ? "true" : undefined}
            aria-current={current ? "true" : undefined}
            title={c.title || t("Новый диалог")}
            className={cn(
              "row-hover flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-start text-sm transition-colors duration-500 disabled:opacity-40",
              current ? "bg-accent text-white" : "text-foreground/70 hover:text-foreground",
            )}
          >
            {busy === c.id ? <SpiralMark spin className="h-3.5 w-3.5 shrink-0" /> : <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-60" />}
            <span className="row-title min-w-0 flex-1 truncate">{c.title || t("Новый диалог")}</span>
            {c.messageCount > 0 ? <span className="shrink-0 text-xs text-muted-foreground">{when(c.updatedAt, locale)}</span> : null}
          </button>
        );
      })}
      {msg ? (
        <p className="px-3 py-1 text-xs text-red-300" data-testid="conversations-msg">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
