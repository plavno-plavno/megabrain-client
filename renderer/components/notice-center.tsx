"use client";

import { createPortal } from "react-dom";
import type { DirectContact } from "../../src/shared/direct";
import { ArrowUpRight, Bell, CheckCheck, RefreshCw, X } from "lucide-react";
import { createSoundPlayer } from "@/lib/sounds";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { api, type SpaceSummary } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { loadHistory, restoreHistory, saveHistory } from "@/lib/notice-history";
import { invitations, noticeQueue, type Item } from "@/lib/notice-queue";
import { cn } from "@/lib/utils";
import { usePagePreviewOccluded } from "./page-preview-occlusion";

const lifetime = 7000;

function Copy({ item }: { item: Item }) {
  const { t } = useI18n();
  if (item.kind === "update") {
    const { version, phase } = item;
    return (
      <span className="block min-w-0 flex-1 text-start">
        <span className="block text-xs font-medium text-muted-foreground">{t("Обновление Meridian0")}</span>
        <span className="mt-1 block text-sm font-semibold leading-5">
          {phase === "ready"
            ? t("Версия {version} готова к установке", { version })
            : phase === "downloading"
              ? t("Загружаем версию {version}…", { version })
              : t("Не удалось загрузить {version}. Повторим автоматически.", { version })}
        </span>
      </span>
    );
  }
  if (item.kind === "direct")
    return (
      <span className="min-w-0 flex-1 text-start">
        <span className="block text-xs font-medium text-muted-foreground">{t("Личное сообщение")}</span>
        <span className="mt-1 block truncate text-sm font-semibold">{item.author || t("Пользователь недоступен")}</span>
      </span>
    );
  const heading =
    item.kind === "invitation"
      ? t("Приглашение в пространство")
      : item.kind === "result"
        ? item.title || t("Результаты агентов")
        : item.mentioned
          ? t("Вас упомянули")
          : t("Новое сообщение");
  const body =
    item.kind === "invitation"
      ? item.inviter
        ? t("{name} приглашает вас в «{space}»", { name: item.inviter, space: item.title })
        : t("Вас пригласили в «{space}»", { space: item.title })
      : item.kind === "result"
        ? item.body
        : [item.author, item.preview].filter(Boolean).join(" · ");
  return (
    <span className="block min-w-0 flex-1 text-start [overflow-wrap:anywhere]">
      <span className="block truncate text-xs font-medium text-muted-foreground">{heading}</span>
      <span dir="auto" className="mt-1 line-clamp-3 text-sm font-semibold leading-5" title={body}>
        {body}
      </span>
    </span>
  );
}

function Pop({ item, more, onRead, onExpire, onView, onList }: { item: Item; more: number; onRead: () => void; onExpire: () => void; onView: () => void; onList: () => void }) {
  const { t } = useI18n();
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [hidden, setHidden] = useState(() => document.hidden || !document.hasFocus());
  const paused = hover || focus || hidden;
  const remaining = useRef(lifetime);
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });
  useEffect(() => {
    const visibility = () => setHidden(document.hidden || !document.hasFocus());
    const blur = () => setHidden(true);
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (focus || hover)) onRead();
    };
    window.addEventListener("blur", blur);
    window.addEventListener("focus", visibility);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", visibility);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("keydown", escape);
    };
  }, [focus, hover, onRead]);
  useEffect(() => {
    if (paused) return;
    const started = performance.now();
    const timer = window.setTimeout(() => expire.current(), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current -= performance.now() - started;
    };
  }, [paused]);

  return (
    <section
      data-testid="notice-toast"
      aria-label={t("Уведомления")}
      className="notice-pop fixed right-5 top-5 z-40 flex w-[min(24rem,calc(100vw-2.5rem))] items-center gap-4 overflow-hidden rounded-[22px] border border-border/70 bg-popover p-4 text-popover-foreground shadow-[0_12px_48px_-12px_#11173645,0_2px_6px_#00000008] dark:shadow-black/50"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false);
      }}
    >
      <div className="notice-portrait" data-pose={item.kind} aria-hidden="true">
        <span className="notice-noli" />
      </div>
      <div className="min-w-0 flex-1">
        <div role="status" aria-atomic="true" className="pe-5">
          <Copy item={item} />
        </div>
        <div className="flex flex-wrap items-center gap-2.5 empty:hidden mt-3">
          {(item.kind !== "update" || item.phase === "ready") && (
            <button
              type="button"
              onClick={onView}
              className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-85"
            >
              {item.kind === "update" ? (
                <>
                  {t("Обновить клиент")} <RefreshCw size={14} aria-hidden />
                </>
              ) : (
                <>
                  {t("Посмотреть")} <ArrowUpRight size={14} aria-hidden />
                </>
              )}
            </button>
          )}
          {more > 0 && (
            <button
              type="button"
              aria-label={t("Уведомления")}
              onClick={onList}
              className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              <Bell size={12} />+{more}
            </button>
          )}
        </div>
      </div>
      <button
        type="button"
        className="absolute end-2 top-2 rounded-full p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
        aria-label={t("Закрыть")}
        onClick={onRead}
      >
        <X size={15} />
      </button>
      <span aria-hidden="true" className="notice-progress" style={{ animationPlayState: paused ? "paused" : "running", animationDuration: lifetime + "ms" }} />
    </section>
  );
}

export function NoticeCenter({
  page,
  target,
  onPage,
  direct,
  directOrg,
  activePeer,
  reviews,
  account,
  userId,
  spaces,
  onOpen,
}: {
  page?: boolean;
  target?: HTMLElement | null;
  onPage?: (open: boolean) => void;
  direct?: DirectContact[];
  directOrg?: number;
  activePeer?: string;
  reviews?:readonly string[];
  account: string;
  userId: string;
  spaces?: SpaceSummary[];
  onOpen: (item: Exclude<Item, { kind: "update" }>) => void;
}) {
  const { t, locale } = useI18n();
  const [items, dispatch] = useReducer(noticeQueue, []);
  const [localOpen, setLocalOpen] = useState(false);
  const open = page ?? localOpen;
  const setOpen = onPage ?? setLocalOpen;
  const [pending, setPending] = useState(() => loadHistory(account));
  const [synced, setSynced] = useState<SpaceSummary[]>();
  const bell = useRef<HTMLButtonElement>(null);

  const occluded = usePagePreviewOccluded();
  const storageKey = "meridian.invitations.v1/" + account;
  const sound = useMemo(() => createSoundPlayer(account), [account]);
  const announced=useRef(new Set<string>());
  useEffect(()=>{
    if(!reviews)return;
    const ids=reviews.map(id=>"review/"+id);
    for(const id of ids)if(!announced.current.has(id)){
      announced.current.add(id);
      dispatch({type:"add",at:Date.now(),notice:{kind:"result",id,title:t("Согласования"),body:t("Требуется ваше решение")}});
    }
    for(const id of announced.current)if(!ids.includes(id)){
      announced.current.delete(id);
      dispatch({type:"remove",id});
    }
  },[reviews,t]);
  const knownInvites = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!spaces || !pending.length) return;
    const rest = directOrg ? [] : pending.filter((item) => item.kind === "direct");
    if (rest.length === pending.length) return;
    dispatch({ type: "history", items: restoreHistory(pending, spaces, directOrg, direct) });
    setPending(rest);
  }, [pending, spaces, directOrg, direct]);

  useEffect(() => {
    if (!spaces) return;
    const invites = invitations(spaces, storageKey, Date.now());
    for (const invite of invites) {
      if (invite.state === "queued" && knownInvites.current && !knownInvites.current.has(invite.id)) sound("notice", invite.id);
    }
    knownInvites.current = new Set(invites.map((i) => i.id));
    dispatch({ type: "restore", items: invites, spaces: spaces.map((s) => s.id) });
    setSynced(spaces);
  }, [spaces, storageKey, sound]);

  useEffect(() => {
    if (!synced || synced !== spaces) return;
    saveHistory(account, items, pending);
    const status: Record<string, Item["state"]> = {};
    for (const s of synced) if (s.invitation) status[`invite/${s.id}/${s.invitation.id}`] = "read";
    for (const item of items) if (item.kind === "invitation") status[item.id] = item.state;
    try {
      localStorage.setItem(storageKey, JSON.stringify(status));
    } catch {
      /* The live queue still works. */
    }
  }, [synced, spaces, items, storageKey, account, pending]);

  useEffect(() => {
    const client = api();
    if (!client) return;
    let acceptSnapshot = true;
    const off = client.onEvent((e) => {
      if (e.kind === "sound") sound(e.cue, e.id);
      if (e.kind === "client.update") {
        if (e.update.phase === "ready") sound("notice", "update/" + e.update.version);
        acceptSnapshot = false;
        dispatch({ type: "update", update: e.update, at: Date.now() });
      }
      if (e.kind === "space.revoked" && e.reason !== "role_changed") dispatch({ type: "revoke", spaceId: e.spaceId });
      if (e.kind === "thread.activity" && e.announce) {
        const m = e.event;
        dispatch({
          type: "add",
          at: Date.now(),
          notice: {
            kind: "message",
            id: JSON.stringify([m.spaceId, m.threadId, m.messageId]),
            spaceId: m.spaceId,
            threadId: m.threadId,
            messageId: m.messageId,
            author: m.author.name,
            preview: m.preview,
            mentioned: m.mentionedUserIds.includes(userId),
          },
        });
      }
      if (e.kind === "dialog" && !e.streamKey && e.event.type === "notification") {
        const n = e.event;
        dispatch({ type: "add", at: Date.now(), notice: { kind: "result", id: "result/" + n.notificationId, title: n.title, body: n.body } });
      }
    });
    void client
      .getClientUpdate?.()
      .then((update) => {
        if (acceptSnapshot && update?.version) dispatch({ type: "update", update, at: Date.now() });
      })
      .catch(() => {});
    return () => {
      acceptSnapshot = false;
      off();
    };
  }, [userId, sound]);

  const previous = useRef<DirectContact[] | undefined>(undefined);
  useEffect(() => {
    if (!direct) return;
    const old = previous.current;
    const active = document.hasFocus() && !document.hidden ? activePeer : undefined;
    if (old?.length) {
      for (const p of direct) {
        if (p.id !== active && p.unread && p.latest && (old.find((prior) => prior.id === p.id)?.latest ?? 0) < p.latest)
          sound("message", JSON.stringify(["direct", p.id, p.latest]));
      }
    }
    dispatch({ type: "direct", peers: direct, org: directOrg, active, initial: !old?.length });
    previous.current = direct;
  }, [direct, directOrg, activePeer, sound]);

  useEffect(() => {
    if (!open) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !occluded) {
        setOpen(false);
        bell.current?.focus();
      }
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [open, occluded, setOpen]);

  const unread = items.filter((i) => i.state !== "read").length;
  const current = items.find((i) => i.kind === "update" && i.state === "queued") ?? items.find((i) => i.state === "queued");
  const visit = (item: Item) => {
    dispatch({ type: "read", id: item.id });
    setOpen(false);
    if (item.kind === "update") {
      if (item.phase === "ready")
        void api()
          ?.restartForUpdate(item.version)
          .catch(() => {});
    } else onOpen(item);
  };
  const inbox = open ? (
    <section data-testid="notice-inbox" aria-label={t("Уведомления")} className="mx-auto flex h-full w-full max-w-chat flex-col overflow-hidden px-4 pt-4">
      <div className="flex items-center gap-2 px-5 py-3">
        <h2 className="me-auto text-xl font-semibold">{t("Уведомления")}</h2>
        {unread > 0 && (
          <button type="button" onClick={() => dispatch({ type: "readAll" })} title={t("Прочитать все")} aria-label={t("Прочитать все")} className="rounded-lg p-2 hover:bg-muted">
            <CheckCheck size={17} />
          </button>
        )}
        <button type="button" aria-label={t("Закрыть")} onClick={() => setOpen(false)} className="rounded-lg p-2 hover:bg-muted">
          <X size={17} />
        </button>
      </div>
      {items.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">{t("Пока нет уведомлений")}</p>}
      <div className="overflow-y-auto">
        {items
          .toReversed()
          .sort((a, b) => b.at - a.at)
          .map((item) => (
            <button key={item.id} type="button" onClick={() => visit(item)} className="flex w-full items-start gap-3 border-t border-border/60 px-5 py-4 hover:bg-muted">
              <span className={cn("mt-1 size-2 shrink-0 rounded-full", item.state !== "read" && "bg-primary")} />
              <Copy item={item} />
              {item.kind === "update" && item.phase === "ready" ? (
                <span className="text-xs font-semibold text-primary">{t("Обновить клиент")}</span>
              ) : (
                <time className="text-xs tabular-nums text-muted-foreground" title={new Date(item.at).toLocaleString(locale)}>
                  {new Date(item.at).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                </time>
              )}
            </button>
          ))}
      </div>
    </section>
  ) : null;
  return (
    <>
      <button
        ref={bell}
        type="button"
        data-atlas="bell"
        data-manual-nav
        aria-current={open ? "page" : undefined}
        data-testid="notice-bell"
        onClick={() => setOpen(true)}
        aria-label={t("Уведомления")}
        title={t("Уведомления")}
        className={cn(
          "relative grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground",
          open && "bg-accent text-accent-foreground",
        )}
      >
        <Bell size={18} />
        {unread > 0 && (
          <span className="absolute -end-1 -top-1 rounded-full bg-primary px-1 text-[10px] font-semibold tabular-nums text-primary-foreground">{unread > 99 ? "99+" : unread}</span>
        )}
      </button>
      {target ? createPortal(inbox, target) : inbox}
      {!occluded && !open && current && (
        <Pop
          key={current.kind === "update" ? current.id + current.phase : current.id}
          item={current}
          more={unread - 1}
          onList={() => setOpen(true)}
          onView={() => visit(current)}
          onRead={() => dispatch({ type: "read", id: current.id })}
          onExpire={() => dispatch({ type: "expire", id: current.id })}
        />
      )}
    </>
  );
}
