"use client";

import { ArrowLeft, ArrowUp, Check, CheckCheck, LockKeyhole } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DirectContact, DirectMessage } from "../../src/shared/direct";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { UserAvatar } from "./user-avatar";

import type { Direct, Draft } from "./direct-messages";

export function DirectChat({ direct, peer, back }: { direct: Direct; peer: DirectContact; back: () => void }) {
  const { t, locale } = useI18n();
  const { drafts, refresh } = direct;
  const [messages, setMessages] = useState<DirectMessage[]>([]);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!failed) return;
    const timer = setTimeout(() => setRetry((n) => n + 1), 5000);
    return () => clearTimeout(timer);
  }, [failed, retry]);

  const [olderFailed, setOlderFailed] = useState(false);
  const [older, setOlder] = useState(false);
  const feed = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const initial = useRef(peer.first);
  const topAnchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const last = messages.at(-1)?.seq;
  const first = messages[0]?.seq;
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(peer.id));
  const saving = !!draft.sending;
  const change = (value: Draft) => drafts.set(peer.id, value);
  const following = useRef(true);
  const seen = useRef(peer.seen);
  const opened = useRef(false);
  useEffect(() => {
    if (last !== undefined && last >= peer.seq) return;
    let stale = false;
    const after = last ?? (initial.current ? Math.max(0, initial.current - 12) : undefined);
    const load = async () => {
      const result = await api()
        ?.direct({ op: "history", peer: peer.id, after })
        .catch(() => undefined);
      if (stale) return;
      setLoading(false);
      if (!result?.ok) {
        setFailed(true);
        return;
      }
      setFailed(false);
      setMessages((old) => [...old, ...result.value.messages]);
    };
    void load();
    return () => {
      stale = true;
    };
  }, [peer.id, peer.seq, last, retry]);
  const previous = async () => {
    if (!first || older) return;
    setOlder(true);
    const page = await api()
      ?.direct({ op: "history", peer: peer.id, before: first })
      .catch(() => undefined);
    setOlder(false);
    if (!page?.ok) {
      setOlderFailed(true);
      return;
    }
    setOlderFailed(false);
    const el = feed.current;
    if (el) topAnchor.current = { height: el.scrollHeight, top: el.scrollTop };
    setMessages((old) => [...page.value.messages, ...old]);
  };
  useLayoutEffect(() => {
    const el = feed.current;
    if (!el || !last) return;
    const anchor = topAnchor.current;
    if (anchor) {
      el.scrollTop = anchor.top + el.scrollHeight - anchor.height;
      topAnchor.current = undefined;
    } else if (!opened.current || following.current) {
      const marker = !opened.current && el.querySelector<HTMLElement>("[data-unread]");
      el.scrollTop = marker ? marker.offsetTop - el.clientHeight / 4 : el.scrollHeight;
      opened.current = true;
    }
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }, [first, last]);
  useEffect(() => {
    const el = feed.current;
    if (!el || !last || !peer.unread) return;
    let busy = false,
      stopped = false;
    const read = async () => {
      if (stopped || busy || document.hidden || !document.hasFocus() || !el.clientHeight) return;
      const rect = el.getBoundingClientRect();
      let seq = Math.max(seen.current, peer.seen);
      for (const row of el.querySelectorAll<HTMLElement>("[data-incoming]")) {
        const box = row.getBoundingClientRect();
        if (box.bottom > rect.top && box.top < rect.bottom) seq = Math.max(seq, Number(row.dataset.incoming));
      }
      if (seq <= Math.max(seen.current, peer.seen)) return;
      busy = true;
      const result = await api()
        ?.direct({ op: "read", peer: peer.id, seq })
        .catch(() => undefined);
      busy = false;
      if (!stopped && result?.ok) {
        seen.current = seq;
        refresh();
      }
    };
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => void read()) : undefined;
    observer?.observe(el);
    el.addEventListener("scroll", read);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    const timer = setInterval(read, 3000);
    void read();
    return () => {
      stopped = true;
      clearInterval(timer);
      observer?.disconnect();
      el.removeEventListener("scroll", read);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [peer.id, peer.seen, peer.unread, first, last, refresh]);

  const send = async () => {
    if (!draft.text.trim() || !peer.name || saving) return;
    const clientId = draft.clientId ?? crypto.randomUUID();
    const pending = { text: draft.text, clientId };
    change({ ...pending, sending: true });
    const result = await api()
      ?.direct({ op: "send", peer: peer.id, text: draft.text, clientId })
      .catch(() => undefined);
    if (drafts.get(peer.id)?.clientId === clientId) {
      change(result?.ok ? { text: "" } : { ...pending, failed: true });
    }
    if (result?.ok) {
      following.current = true;
      refresh();
      setRetry((n) => n + 1);
    }
    composer.current?.focus();
  };
  const name = peer.name ?? t("Пользователь недоступен");
  return (
    <section data-testid="direct-chat" className="flex h-full min-w-0 flex-col">
      <header className="flex items-center gap-3 border-b border-border px-4 py-3">
        <button type="button" aria-label={t("Назад")} onClick={back} className="rounded-lg p-2 hover:bg-muted">
          <ArrowLeft size={18} className="rtl:rotate-180" />
        </button>
        <UserAvatar name={name} email={peer.email} seed={peer.id} avatarUrl={peer.avatar} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold">{name}</h1>
          <p className="truncate text-xs text-muted-foreground">{peer.department || peer.email}</p>
        </div>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <LockKeyhole size={14} />
          {t("Только вы вдвоём")}
        </span>
      </header>
      <div
        ref={feed}
        onScroll={(event) => {
          const el = event.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        className="relative min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
      >
        <div className="mx-auto flex min-h-full max-w-chat flex-col justify-end gap-3 px-6 py-5">
          {first && first > 1 ? (
            <button type="button" onClick={() => void previous()} disabled={older} className="self-center rounded-lg px-3 py-2 text-xs text-primary hover:bg-muted">
              {olderFailed ? t("Повторить") : t("Показать предыдущие")}
            </button>
          ) : null}
          {!messages.length && !loading && !failed && (
            <div className="my-auto flex flex-col items-center gap-3 py-8 text-center">
              <UserAvatar name={name} seed={peer.id} avatarUrl={peer.avatar} className="size-16 text-xl" />
              <h2 className="text-xl font-semibold">{name}</h2>
              <p className="text-sm text-muted-foreground">{t("Личная переписка без участия Атласа")}</p>
            </div>
          )}
          {messages.map((m, i) => {
            const date = new Date(m.at);
            const read = m.seq <= peer.peerSeen;
            return (
              <div key={m.seq} className="flex flex-col gap-2">
                {(!i || new Date(messages[i - 1]!.at).toDateString() !== date.toDateString()) && (
                  <time className="self-center text-xs text-muted-foreground">{date.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" })}</time>
                )}
                {m.seq === initial.current && (
                  <div data-unread className="text-center text-xs font-medium text-primary">
                    {t("Непрочитанные")}
                  </div>
                )}
                <div
                  data-incoming={m.mine ? undefined : m.seq}
                  className={cn("max-w-[82%] rounded-2xl px-4 py-2.5", m.mine ? "self-end rounded-ee-md bg-primary text-primary-foreground" : "self-start rounded-es-md bg-muted")}
                >
                  <p dir="auto" className="whitespace-pre-wrap text-[15px] leading-relaxed [overflow-wrap:anywhere]">
                    {m.text}
                  </p>
                  <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] opacity-75">
                    <time>{date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}</time>
                    {m.mine && (
                      <span title={read ? t("Прочитано") : t("Отправлено")} aria-label={read ? t("Прочитано") : t("Отправлено")}>
                        {read ? <CheckCheck size={15} /> : <Check size={15} />}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
          {loading && <p className="self-center text-sm text-muted-foreground">{t("Загрузка…")}</p>}
        </div>
      </div>
      <div className="mx-auto w-full max-w-chat px-5 pb-5 pt-2">
        {failed && (
          <button type="button" onClick={() => setRetry((n) => n + 1)} className="mb-2 text-sm text-destructive">
            {t("Нет связи")} · {t("Повторить")}
          </button>
        )}
        {draft.failed && (
          <p role="alert" className="mb-2 text-sm text-destructive">
            {t("Отправка не подтверждена. Повторите попытку.")}
          </p>
        )}
        {peer.name && (
          <form
            className="flex items-end gap-3 rounded-2xl border border-border bg-card p-2 shadow-sm focus-within:border-primary"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <textarea
              ref={composer}
              aria-label={t("Личное сообщение")}
              placeholder={t("Написать · {name}", { name })}
              rows={1}
              maxLength={8000}
              readOnly={saving}
              className="max-h-40 min-h-10 min-w-0 flex-1 resize-none bg-transparent px-3 py-2 text-base outline-none [field-sizing:content]"
              value={draft.text}
              onChange={(e) => change({ text: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button
              type="submit"
              aria-label={draft.failed ? t("Повторить") : t("Отправить")}
              disabled={saving || !draft.text.trim()}
              className="grid size-10 place-items-center rounded-full bg-primary text-primary-foreground disabled:opacity-35"
            >
              <ArrowUp size={18} />
            </button>
          </form>
        )}
      </div>
    </section>
  );
}
