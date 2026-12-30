"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { ArrowDown, Bot, History } from "lucide-react";
import { displaySpaceMemberName, resolveSpaceMember, type SpaceMemberView } from "../../src/shared/spaces";
import type { CitationRef, SearchContextResult, SearchFileSection } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { CitationList, Markdown } from "@/lib/markdown";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { AgentRecipients } from "./agent-recipients";
import { OrchestratorAvatar, UserAvatar } from "@/components/user-avatar";

export const MESSAGE_HIGHLIGHT_MS = 2500;

export interface MessageFocusTarget {
  readonly nonce: number;
  readonly messageId: string;
  readonly seq?: number;
}

export interface FileNavigationTarget {
  readonly nonce: number;
  readonly path: string;
  readonly section: SearchFileSection;
  readonly reportPath?: string;
  readonly searchQuery?: string;
}

export interface HistoricalContextState {
  readonly context: SearchContextResult;
  readonly reason: "old" | "conflict";
  readonly title?: string;
}

/**
 * Finds a message DOM node by `data-message-id` safely (without relying on `CSS.escape`),
 * scrolls it to the vertical center, and applies a temporary highlight pulse.
 */
export function useMessageFocus(
  containerRef: RefObject<HTMLElement | null>,
  target: MessageFocusTarget | null | undefined,
  contentKey: string | number,
  lenisRef?: RefObject<{ stop?: () => void; start?: () => void } | null>,
): { highlightedMessageId: string | null; hasActiveFocus: boolean } {
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const handledNonceRef = useRef<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (!target) return;
    if (handledNonceRef.current === target.nonce) return;
    const container = containerRef.current;
    if (!container) return;
    const nodes = container.querySelectorAll<HTMLElement>("[data-message-id]");
    const match = Array.from(nodes).find((n) => n.dataset.messageId === target.messageId);
    if (!match) return;

    handledNonceRef.current = target.nonce;
    // Pause smooth scroll animation so it does not pull the viewport back to the bottom.
    lenisRef?.current?.stop?.();
    void match.scrollIntoView?.({ block: "center" });
    lenisRef?.current?.start?.();

    setHighlightedMessageId(target.messageId);
    if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined;
      setHighlightedMessageId((curr) => (curr === target.messageId ? null : curr));
    }, MESSAGE_HIGHLIGHT_MS);
  }, [containerRef, contentKey, lenisRef, target]);

  useEffect(
    () => () => {
      if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    },
    [],
  );

  return {
    highlightedMessageId,
    hasActiveFocus: Boolean(target && (handledNonceRef.current !== target.nonce || highlightedMessageId === target.messageId)),
  };
}

/** Top banner for read-only historical context snapshots (`search.context.result`). */
export function HistoricalContextBanner({
  title,
  reason,
  onReturn,
}: {
  title?: string;
  reason: "old" | "conflict";
  onReturn: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      data-testid="historical-context-banner"
      data-reason={reason}
      className="flex flex-wrap items-center gap-3 border-b border-amber-500/25 bg-amber-500/10 px-5 py-2.5 text-xs"
    >
      <History className="h-4 w-4 shrink-0 text-warning" />
      <div className="min-w-0 flex-1 text-start">
        <p className="font-medium text-foreground">
          {reason === "conflict"
            ? t("Режим чтения истории (текущий диалог активен)")
            : t("Просмотр исторического фрагмента переписки")}
        </p>
        {title ? <p className="truncate text-muted-foreground">{title}</p> : null}
      </div>
      <Button
        variant="outline"
        onClick={onReturn}
        data-testid="historical-context-return"
        className="ms-auto h-7 shrink-0 px-3 text-xs"
      >
        <ArrowDown className="h-3.5 w-3.5" /> {t("Вернуться к последним")}
      </Button>
    </div>
  );
}

/** Historical message list + locked composer prompt shared by personal Dialog and SpaceThreadView. */
export function HistoricalContextView({
  state,
  members,
  openLink,
  onOpenCitation,
  onReturn,
  focusNonce,
}: {
  state: HistoricalContextState;
  members?: readonly SpaceMemberView[];
  openLink: (url: string) => void;
  onOpenCitation?: (citation: CitationRef) => void;
  onReturn: () => void;
  focusNonce: number;
}) {
  const { t, locale } = useI18n();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const { highlightedMessageId } = useMessageFocus(
    scrollerRef,
    { nonce: focusNonce, messageId: state.context.focusMessageId },
    state.context.messages.length,
  );

  const isSpace = state.context.scope === "space";

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="historical-context-view">
      <HistoricalContextBanner title={state.title} reason={state.reason} onReturn={onReturn} />
      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="historical-context-feed">
        <div className="chat-column mx-auto w-full max-w-chat space-y-4 px-6 py-6">
          {state.context.hasOlder ? (
            <p className="text-center text-xs text-muted-foreground" data-testid="historical-has-older">
              {t("Выше есть более ранние сообщения")}
            </p>
          ) : null}

          {state.context.messages.map((m) => {
            const highlighted = highlightedMessageId === m.id;
            const timeLabel = m.ts
              ? (() => {
                  const d = new Date(m.ts);
                  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
                })()
              : "";

            if (m.role === "user") {
              if (isSpace) {
                const member = resolveSpaceMember(members, m.author?.id);
                const authorName = displaySpaceMemberName(members, m.author?.id, m.author?.name, t("Участник"));
                return (
                  <div
                    key={m.id}
                    data-message-id={m.id}
                    data-search-highlighted={highlighted ? "true" : undefined}
                    data-testid="historical-msg-user"
                    className={cn(
                      "flex items-start justify-start gap-3 rounded-2xl p-1 transition-all duration-300",
                      highlighted && "bg-amber-400/15 ring-2 ring-amber-400/70",
                    )}
                  >
                    <UserAvatar name={authorName} email={member?.email} avatarUrl={member?.avatarUrl} seed={m.author?.id ?? authorName} size="lg" className="mt-0.5" />
                    <div className="min-w-0 max-w-[85%] rounded-2xl border border-border bg-card px-4 py-2.5 text-[17px] [overflow-wrap:anywhere]">
                      <div className="mb-1 flex items-center gap-2 text-xs">
                        <span className="font-medium text-foreground">{authorName}</span>
                        <AgentRecipients ids={m.addressedAgentIds} />
                        {timeLabel ? <span className="ms-auto text-[11px] text-muted-foreground">{timeLabel}</span> : null}
                      </div>
                      <p className="leading-relaxed whitespace-pre-wrap">{m.text}</p>
                    </div>
                  </div>
                );
              }
              return (
                <div
                  key={m.id}
                  data-message-id={m.id}
                  data-search-highlighted={highlighted ? "true" : undefined}
                  data-testid="historical-msg-user"
                  className={cn(
                    "flex justify-end rounded-3xl p-1 transition-all duration-300",
                    highlighted && "bg-amber-400/15 ring-2 ring-amber-400/70",
                  )}
                >
                  <div className="max-w-[80%] rounded-3xl bg-secondary px-5 py-2.5 text-lg leading-relaxed [overflow-wrap:anywhere]">
                    <p className="whitespace-pre-wrap">{m.text}</p>
                  </div>
                </div>
              );
            }

            const isOrchestrator = !m.author?.id || m.author.id === "harness";
            return (
              <div
                key={m.id}
                data-message-id={m.id}
                data-search-highlighted={highlighted ? "true" : undefined}
                data-testid="historical-msg-assistant"
                className={cn(
                  "flex items-start gap-3 rounded-2xl p-1.5 transition-all duration-300",
                  highlighted && "bg-amber-400/15 ring-2 ring-amber-400/70",
                )}
              >
                {isOrchestrator ? (
                  <OrchestratorAvatar size="lg" className="mt-0.5" />
                ) : (
                  <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent text-brand">
                    <Bot className="h-4 w-4" />
                  </span>
                )}
                <div className="min-w-0 flex-1 text-lg leading-relaxed">
                  {isSpace && (isOrchestrator || m.author?.name) ? (
                    <div className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{isOrchestrator ? t("Атлас") : m.author?.name}</span>
                      {timeLabel ? <span className="ms-auto text-[11px]">{timeLabel}</span> : null}
                    </div>
                  ) : null}
                  <Markdown text={m.text} openLink={openLink} citations={m.citations} onOpenCitation={onOpenCitation} />
                  <CitationList citations={m.citations} onOpenCitation={onOpenCitation} />
                </div>
              </div>
            );
          })}

          {state.context.hasNewer ? (
            <p className="text-center text-xs text-muted-foreground" data-testid="historical-has-newer">
              {t("Ниже есть более поздние сообщения")}
            </p>
          ) : null}
        </div>
      </div>

      <div
        data-testid="historical-composer-locked"
        className="flex flex-wrap items-center justify-center gap-3 border-t border-border bg-sidebar/40 px-6 py-3 text-xs text-muted-foreground"
      >
        <span>{t("Вернитесь к последним сообщениям, чтобы написать")}</span>
        <button
          type="button"
          onClick={onReturn}
          className="font-medium text-primary underline underline-offset-2 hover:text-primary/80"
        >
          {t("Вернуться к последним")}
        </button>
      </div>
    </div>
  );
}
