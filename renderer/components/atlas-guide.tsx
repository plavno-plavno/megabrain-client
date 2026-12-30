"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Compass, LockKeyhole, X } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { atlasIntent, checkAccess, resolveGoal, type AtlasGoal, type Destination } from "@/lib/atlas-navigation";
import { cn } from "@/lib/utils";

type State = { prompt?: string; busy?: boolean; note?: string; choices?: Destination[]; target?: Destination; more?: boolean };
type Guide = {
  ask: (text: string, panel?: boolean) => boolean;
  start: () => void;
  close: () => void;
  personal: () => void;
  state: State | null;
  choose: (destination: Destination) => void;
  back?: () => void;
  drafts: Map<string, unknown>;
};
const GuideContext = createContext<Guide | null>(null);
export const useAtlas = () => useContext(GuideContext);

// In-memory only. The enclosing provider is remounted on account change and
// destroyed at logout. A draft is never copied between streams.
export function useWorkspaceDraft<T>(key: string, initial: T) {
  const store = useAtlas()?.drafts;
  const [value, setValue] = useState<T>(() => (store?.has(key) ? (store.get(key) as T) : initial));
  useLayoutEffect(() => {
    store?.set(key, value);
  }, [store, key, value]);
  return [value, setValue] as const;
}
export function AtlasGuide({
  children,
  spaceId,
  navigate,
  capture,
  unfold,
  clearDialog,
  blocked,
  disabled,
}: {
  children: ReactNode;
  spaceId?: string;
  navigate: (dest: Destination) => void;
  capture: () => () => void;
  unfold: () => void;
  clearDialog: () => void;
  blocked: boolean;
  disabled: boolean;
}) {
  const t = useT();
  const [state, set] = useState<State | null>(null);
  const serial = useRef(0);
  const origin = useRef<(() => void) | undefined>(undefined);
  const drafts = useMemo(() => new Map<string, unknown>(), []);
  const close = () => {
    serial.current++;
    origin.current = undefined;
    set(null);
  };
  const start = () => {
    serial.current++;
    set({ prompt: "" });
  };
  const fail = (reason: unknown) => {
    const code = reason instanceof Error ? reason.message : "";
    set({
      note:
        code === "owner"
          ? t("Только владелец может приглашать участников.")
          : code === "editor"
            ? t("Нужна роль редактора или владельца.")
            : code === "missing"
              ? t("Раздел недоступен. Проверьте права или выберите другое место.")
              : t("Не удалось открыть раздел. Проверьте подключение."),
    });
  };
  useLayoutEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  useEffect(() => {
    if (disabled) close();
  }, [disabled]);
  useEffect(
    () =>
      api()?.onEvent((e) => {
        if (e.kind === "conversations") drafts.delete("personal");
        if (e.kind === "space.revoked") {
          drafts.delete("threads");
          close();
        }
        if (e.kind === "navigate") close();
      }),
    [drafts],
  );
  useEffect(() => {
    if (!state) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector('[role="dialog"]')) close();
    };
    const manual = (e: MouseEvent) => {
      if (
        (e.target as HTMLElement).closest?.(
          '[data-manual-nav], [data-testid="thread-item"], [data-testid="space-tabs"] button, [data-testid="search-hit"], [data-testid="notice-inbox"] button',
        )
      )
        close();
    };
    window.addEventListener("keydown", escape);
    document.addEventListener("click", manual, true);
    return () => {
      window.removeEventListener("keydown", escape);
      document.removeEventListener("click", manual, true);
    };
  }, [state]);
  const choose = async (dest: Destination) => {
    const id = ++serial.current;
    set({ busy: true });
    try {
      const client = api();
      if (!client) throw Error("offline");
      await checkAccess(dest, client);
      if (id !== serial.current) return;
      origin.current ??= capture();
      if (["new-space", "new-dialog"].includes(dest.goal.anchor)) unfold();
      navigate(dest);
      set({ target: dest });
    } catch (e) {
      if (id === serial.current) fail(e);
    }
  };
  const find = async (goal: AtlasGoal) => {
    const id = ++serial.current;
    set({ busy: true });
    try {
      const client = api();
      if (!client) throw Error("offline");
      const { choices, more } = await resolveGoal(goal, client, spaceId);
      if (id !== serial.current) return;
      if (choices.length === 1 && !more && !goal.suggest) {
        void choose(choices[0]!);
        return;
      }
      if (!choices.length) {
        set({ note: t("Совпадений нет. Уточните название или проверьте доступ.") });
        return;
      }
      set({ choices, more });
    } catch (e) {
      if (id === serial.current) fail(e);
    }
  };
  const ask = (text: string, panel = false) => {
    const goal = atlasIntent(text, panel);
    if (!goal || disabled) return false;
    if (goal.suggest && !panel) {
      serial.current++;
      set({ choices: undefined, prompt: text, note: t("Показать в Meridian") });
      return false;
    }
    void find(panel ? { ...goal, suggest: goal.kind === "space" && !goal.space } : goal);
    return true;
  };
  const personal = async () => {
    if (blocked) {
      set({ note: t("Сначала завершите работу с вложениями в личном диалоге.") });
      return;
    }
    const id = ++serial.current;
    const restore = capture();
    set({ busy: true });
    try {
      const result = await api()?.switchConversation();
      if (id !== serial.current) return;
      if (!result?.ok) {
        set({ note: t("Дождитесь ответа помощника, затем переключайтесь.") });
        return;
      }
      origin.current = restore;
      drafts.delete("personal");
      clearDialog();
      set({ target: { title: t("Новый диалог"), goal: { anchor: "private-input", label: "Новый диалог" } } });
    } catch (e) {
      if (id === serial.current) fail(e);
    }
  };
  useEffect(() => {
    const target = state?.target;
    if (!target) return;
    let el: HTMLElement | undefined;
    const locate = () => {
      const key = target.goal.anchor === "sounds" && !document.querySelector('[data-atlas="sounds"]') ? "preferences" : target.goal.anchor;
      const node = Array.from(document.querySelectorAll<HTMLElement>("[data-atlas]")).find(
        (n) =>
          n.dataset.atlas === key && !n.closest("[hidden],[inert]") && (key !== "thread" || (n.dataset.threadId === target.threadId && n.getAttribute("aria-current") === "true")),
      );
      if (!node) return false;
      if (node.matches(":disabled")) {
        fail(Error("missing"));
        return true;
      }
      if (el && el !== node) delete el.dataset.atlasHighlight;
      if (node === el) return true;
      el = node;
      el.dataset.atlasHighlight = "true";
      el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return true;
    };
    const follow = target.goal.anchor === "sounds";
    const observer = new MutationObserver(() => {
      if (locate()) {
        if (!follow) observer.disconnect();
        clearTimeout(timeout);
      }
    });
    const timeout = setTimeout(() => {
      observer.disconnect();
      fail(Error("missing"));
    }, 5500);
    if (locate()) clearTimeout(timeout);
    if (!el || follow) observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-current", "hidden"] });
    return () => {
      observer.disconnect();
      clearTimeout(timeout);
      if (el) delete el.dataset.atlasHighlight;
    };
  }, [state?.target]);
  const back = origin.current
    ? () => {
        const restore = origin.current;
        close();
        restore?.();
      }
    : undefined;
  return <GuideContext.Provider value={{ ask, start, close, state, choose, personal, back, drafts }}>{children}</GuideContext.Provider>;
}

export function AtlasToggle({ compact }: { compact: boolean }) {
  const guide = useAtlas();
  const t = useT();
  return (
    <button
      type="button"
      data-testid="atlas-nav"
      aria-expanded={!!guide?.state}
      onClick={() => (guide?.state ? guide.close() : guide?.start())}
      title={t("Навигация с Атласом")}
      aria-label={t("Навигация с Атласом")}
      className={cn(
        "nav-item flex items-center gap-3 rounded-lg text-sm hover:bg-accent",
        compact ? "size-10 justify-center" : "h-9 w-full px-3",
        guide?.state ? "bg-accent text-brand" : "text-muted-foreground",
      )}
    >
      <Compass className="size-5 shrink-0 text-brand" />
      {!compact && <span className="truncate">{t("Навигация с Атласом")}</span>}
    </button>
  );
}

export function PrivateHint() {
  const t = useT(),
    guide = useAtlas();
  if (!guide) return null;
  return (
    <div role="status" data-testid="atlas-private-hint" className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-accent/50 p-3 text-sm">
      <LockKeyhole className="size-4 shrink-0 text-brand" />
      <span className="min-w-48 flex-1">{t("Это общий тред. Для личного разговора начните новый диалог. Текст и вложения останутся здесь.")}</span>
      <button type="button" disabled={guide.state?.busy} onClick={guide.personal} className="rounded-lg bg-primary px-3 py-2 text-primary-foreground">
        {t("Новый диалог")}
      </button>
    </div>
  );
}

export function AtlasBar() {
  const g = useAtlas(),
    t = useT();
  const input = useRef<HTMLInputElement>(null);
  const s = g?.state;
  if (!g || !s) return null;
  const target = s.target;
  const button = "inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-sm font-medium hover:bg-accent focus-visible:outline-brand";
  const title = target?.spaceId ? target.title : target?.goal.anchor === "sounds" ? t("Настройки пользователя") + " → " + t("Звуки") : t(target?.goal.label ?? "Атлас");
  return (
    <section data-testid="atlas-bar" aria-label={t("Навигация с Атласом")} className="max-h-[42vh] shrink-0 overflow-y-auto border-b border-border bg-card px-4 py-2 text-sm">
      <div className="mx-auto flex max-w-5xl items-center gap-2">
        <Compass className="size-5 shrink-0 text-brand" />
        <strong className="text-brand">{t("Атлас")}</strong>
        <div className="min-w-0 flex-1" role="status">
          {s.busy ? (
            t("Поиск…")
          ) : target ? (
            <p className="truncate">
              {title}
              {target.spaceId && target.goal.tab ? " · " + t(target.goal.label) : ""}
            </p>
          ) : s.prompt ? (
            <button type="button" className={button + " text-brand"} onClick={() => g.ask(s.prompt!, true)}>
              {s.note} <ArrowRight className="size-4" />
            </button>
          ) : (
            (s.note ?? (s.choices ? t("Куда перейти?") : t("Куда вас провести?")))
          )}
        </div>
        {g.back && (
          <button type="button" data-testid="atlas-back" className={button} onClick={g.back}>
            <ArrowLeft className="size-4" />
            {t("Назад")}
          </button>
        )}
        {!s.busy && s.prompt !== "" && (
          <button type="button" className={button} onClick={g.start}>
            {t("Поиск")}
          </button>
        )}
        <button type="button" aria-label={t("Завершить")} title={t("Завершить")} className={button} onClick={g.close}>
          <X className="size-4" />
        </button>
      </div>
      {s.prompt === "" && (
        <form
          className="mx-auto flex max-w-5xl flex-wrap items-center gap-2 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            g.ask(input.current?.value ?? "", true);
          }}
        >
          <input
            ref={input}
            autoFocus
            autoComplete="off"
            maxLength={300}
            data-testid="atlas-query"
            aria-label={t("Куда вас провести?")}
            placeholder={t("Открой #показ или покажи, где подключить контекст")}
            className="min-w-48 flex-1 rounded-lg border border-border bg-background px-3 py-2"
          />
          <button type="submit" aria-label={t("Поиск")} className={button + " bg-accent"}>
            <ArrowRight className="size-4" />
          </button>
          <div className="flex w-full flex-wrap items-center gap-1 text-muted-foreground">
            <button className={button} type="button" onClick={g.personal}>
              <LockKeyhole className="size-4" />
              {t("Новый диалог")}
            </button>
            {["Участники", "Контексты", "Поручения", "Файлы и ресурсы", "Уведомления"].map((label) => (
              <button className={button} key={label} type="button" onClick={() => g.ask(label, true)}>
                {t(label)}
              </button>
            ))}
          </div>
        </form>
      )}
      {s.choices && (
        <div className="mx-auto max-w-5xl">
          {s.choices.map((d, i) => (
            <button
              key={i}
              type="button"
              data-testid="atlas-choice"
              className="flex w-full items-center justify-between gap-2 rounded-lg p-2 text-start hover:bg-accent"
              onClick={() => g.choose(d)}
            >
              <span className="min-w-0 truncate">
                {d.spaceId ? d.title : t(d.goal.label)}
                {d.hit?.kind === "thread_message" && <small className="block truncate text-muted-foreground">{d.hit.snippet}</small>}
              </span>
              <ArrowRight className="size-4 shrink-0" />
            </button>
          ))}
          {s.more && <p>{t("Есть ещё результаты. Уточните запрос.")}</p>}
        </div>
      )}
      {target?.goal.anchor === "new-dialog" && (
        <div className="mx-auto flex max-w-5xl items-center gap-3 text-muted-foreground">
          <span>{t("Участники пространства не видят личный диалог. Уже отправленное останется в треде.")}</span>
          <button type="button" className={button + " text-brand"} onClick={g.personal}>
            {t("Новый диалог")}
          </button>
        </div>
      )}
    </section>
  );
}
