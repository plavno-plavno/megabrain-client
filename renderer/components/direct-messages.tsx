"use client";

import { ChevronDown, MessagesSquare, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DirectContact } from "../../src/shared/direct";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { UserAvatar } from "./user-avatar";

export type Draft = { text: string; clientId?: string; failed?: boolean; sending?: boolean };

// A send can finish after the user has switched away and back to this peer.
function createDrafts() {
  const values = new Map<string, Draft>();
  const listeners = new Set<() => void>();
  const blank: Draft = { text: "" };
  return {
    get: (id: string) => values.get(id) ?? blank,
    set(id: string, value: Draft) {
      if (value.text) values.set(id, value);
      else values.delete(id);
      listeners.forEach((notify) => notify());
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}
type Snapshot = { account: string; org: number; peers: DirectContact[] };
const empty: DirectContact[] = [];

// Only the directory and read markers are shared across screens. Chat bodies
// never enter the assistant's store, local storage, or workspace search.
export function useDirect(account: string, enabled: boolean) {
  const [data, setData] = useState<Snapshot>();
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    const client = api();
    if (!enabled || !client?.direct) {
      setData(undefined);
      return;
    }
    let stopped = false,
      timer = 0,
      inFlight = false,
      nextDirectory = 0;
    const poll = async () => {
      if (stopped || inFlight) return;
      inFlight = true;
      clearTimeout(timer);
      const directory = Date.now() >= nextDirectory;
      const result = await client.direct({ op: "list", directory }).catch(() => undefined);
      if (stopped) return;
      inFlight = false;
      let delay = document.hidden ? 10000 : 3000;
      if (result?.ok) {
        const { peers, org } = result.value;
        if (directory) nextDirectory = Date.now() + 60000;
        setFailed(false);
        setData((old) => {
          const same = old?.account === account && old.org === org;
          let next = peers;
          if (!directory && same) {
            const byId = new Map(old.peers.map((p) => [p.id, p]));
            const recent = peers.map((p) => {
              const previous = byId.get(p.id);
              byId.delete(p.id);
              return { ...p, avatar: p.name ? (previous?.avatar ?? null) : null };
            });
            next = [...recent, ...[...byId.values()].filter((p) => !p.seq)];
          }
          if (same && JSON.stringify(old.peers) === JSON.stringify(next)) return old;
          return { account, peers: next, org };
        });
      } else {
        setFailed(true);
        delay = 15000;
        if (result && ["direct_forbidden", "signed_out", "Unauthorized", "Forbidden"].includes(result.error.code)) setData(undefined);
      }
      timer = window.setTimeout(poll, delay);
    };
    void poll();
    window.addEventListener("focus", poll);
    window.addEventListener("online", poll);
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("focus", poll);
      window.removeEventListener("online", poll);
    };
  }, [account, enabled, tick]);
  const current = enabled && data?.account === account ? data : undefined;
  const drafts = useMemo(createDrafts, [account, current?.org]);
  return { peers: current?.peers ?? empty, org: current?.org, drafts, refresh, failed };
}
export type Direct = ReturnType<typeof useDirect>;

export function DirectNav({ direct, active, open, compact, expand }: { direct: Direct; active?: string; open: (id: string) => void; compact: boolean; expand: () => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { peers, failed, refresh } = direct;
  const q = query.trim().toLocaleLowerCase();
  const matches = q ? peers.filter((p) => [p.name, p.department, p.email].some((x) => x?.toLocaleLowerCase().includes(q))) : peers;
  const unread = peers.reduce((n, p) => n + p.unread, 0);
  if (compact)
    return (
      <button
        type="button"
        className="relative grid size-10 shrink-0 place-items-center rounded-lg hover:bg-accent"
        data-atlas="direct"
        title={t("Личные сообщения")}
        aria-label={t("Личные сообщения")}
        onClick={expand}
      >
        <MessagesSquare size={19} />
        {unread > 0 && <span className="absolute end-0 top-0 rounded-full bg-primary px-1 text-[10px] text-primary-foreground">{unread}</span>}
      </button>
    );
  const visible = expanded || q ? matches : matches.filter((p, i) => i < 5 || p.unread || p.id === active);
  return (
    <section data-testid="direct-nav" aria-label={t("Личные сообщения")}>
      <div className="mb-1 flex items-center gap-2 px-2 text-xs font-semibold text-muted-foreground">
        <h2 className="flex-1">{t("Личные сообщения")}</h2>
        {unread > 0 && <span className="tabular-nums text-primary">{unread}</span>}
        <button
          type="button"
          data-atlas="direct"
          aria-label={t("Найти коллегу")}
          title={t("Найти коллегу")}
          className="rounded p-1 hover:bg-accent"
          onClick={() => {
            setExpanded(!expanded);
            setQuery("");
            requestAnimationFrame(() => input.current?.focus());
          }}
        >
          <Search size={15} />
        </button>
      </div>
      {expanded && (
        <input
          ref={input}
          className="mb-1 w-full rounded-lg border border-border bg-background px-2 py-1.5 text-sm"
          placeholder={t("Имя, почта или отдел")}
          aria-label={t("Найти коллегу")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setQuery("");
              setExpanded(false);
            }
            if (e.key === "Enter" && matches[0]) open(matches[0].id);
          }}
        />
      )}
      <div className="max-h-[35vh] overflow-y-auto">
        {visible.map((p) => (
          <button
            key={p.id}
            data-manual-nav
            data-testid="direct-contact"
            type="button"
            aria-current={active === p.id ? "page" : undefined}
            title={p.email ?? undefined}
            onClick={() => open(p.id)}
            className={cn(
              "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start text-sm hover:bg-accent/60",
              active === p.id && "bg-accent text-accent-foreground",
              p.unread > 0 && "font-semibold",
            )}
          >
            <UserAvatar name={p.name} email={p.email} seed={p.id} avatarUrl={p.avatar} size="md" />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{p.name ?? t("Пользователь недоступен")}</span>
              {expanded && <span className="block truncate text-xs font-normal text-muted-foreground">{p.department || p.email}</span>}
            </span>
            {p.unread > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">{p.unread}</span>}
          </button>
        ))}
      </div>
      {!expanded && visible.length < matches.length && (
        <button type="button" onClick={() => setExpanded(true)} className="flex items-center gap-1 px-2 py-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronDown size={14} />
          {t("Все сотрудники")}
        </button>
      )}
      {failed ? (
        <button type="button" className="px-2 text-xs text-muted-foreground" onClick={refresh}>
          {t("Нет связи")} · {t("Повторить")}
        </button>
      ) : (
        !visible.length && direct.org && <p className="p-2 text-xs text-muted-foreground">{t("Никого не найдено")}</p>
      )}
    </section>
  );
}
