"use client";

import { useCallback, useEffect, useState } from "react";
import { MessageSquare, Plus } from "lucide-react";
import { api, type ConversationList } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { SpiralMark } from "@/components/ui/spring-logo";

/** Sorts conversations by updated timestamp (newest first) without jumping on selection. */
function sortConversations<T extends { id: string; updatedAt: string; messageCount: number }>(items: readonly T[]): T[] {
  const rank = (c: T): number => {
    const parsed = Date.parse(c.updatedAt);
    if (!Number.isNaN(parsed)) return parsed;
    return c.messageCount === 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  };
  return [...items].sort((a, b) => rank(b) - rank(a) || a.id.localeCompare(b.id));
}

/** Formats last message timestamp: time for today, otherwise date. */
function when(iso: string, locale: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(locale, { day: "numeric", month: "short" });
}

/** Sidebar conversations: start a new conversation or return to previous ones (`conversation` spec, "Previous conversations"). */
export function ConversationsNav({ online, visible = true, onOpen, onHistory }: { online: boolean; visible?: boolean; onOpen: () => void; onHistory?: (hasHistory: boolean) => void }) {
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
  // List refreshes on conversation switch (here or on another device) and after a reply: title and order update.
  useEffect(
    () =>
      api()?.onEvent((e) => {
        if (e.kind === "conversations" || (e.kind === "dialog" && e.event.type === "assistant.message")) load();
      }),
    [load],
  );

  useEffect(() => {
    if (list) onHistory?.(list.conversations.some((c) => c.messageCount > 0));
  }, [list, onHistory]);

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

  const items = sortConversations(list?.conversations.filter((c) => c.messageCount > 0 || c.id === list.currentId) ?? []);
  return (
    <div data-testid="conversations">
      <div className="flex items-center justify-between px-3 pb-1">
        <p className="text-xs text-muted-foreground light:font-semibold light:text-foreground">{t("Диалоги")}</p>
        <button
          type="button"
          onClick={() => go()}
          disabled={!online || busy !== null}
          data-atlas="new-dialog" data-testid="conversation-new"
          title={t("Новый диалог")}
          aria-label={t("Новый диалог")}
          className="rounded-full p-1 text-muted-foreground transition-[background-color,color,transform] duration-500 hover:rotate-90 hover:bg-primary hover:text-primary-foreground disabled:pointer-events-none disabled:opacity-40"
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
            data-manual-nav data-testid="conversation"
            data-current={current ? "true" : undefined}
            aria-current={visible && current ? "true" : undefined}
            title={c.title || t("Новый диалог")}
            className={cn(
              "nav-item nav-entry flex h-8 w-full items-center gap-2 rounded-lg px-3 text-start text-sm transition-colors disabled:opacity-40",
              visible && current ? "bg-accent text-accent-foreground" : "text-foreground/70 hover:bg-accent/50 hover:text-foreground",
            )}
          >
            {busy === c.id ? <SpiralMark spin className="h-3.5 w-3.5 shrink-0" /> : <MessageSquare className="h-3.5 w-3.5 shrink-0 dark:opacity-60" />}
            <span className="min-w-0 flex-1 truncate">{c.title || t("Новый диалог")}</span>
            {c.messageCount > 0 ? <span className="shrink-0 text-xs text-muted-foreground">{when(c.updatedAt, locale)}</span> : null}
          </button>
        );
      })}
      {msg ? (
        <p className="px-3 py-1 text-xs text-danger" data-testid="conversations-msg">
          {msg}
        </p>
      ) : null}
    </div>
  );
}
