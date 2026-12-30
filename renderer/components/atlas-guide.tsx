"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, LockKeyhole, X } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { atlasIntent, checkAccess, newDialogRequest, resolveGoal, type AtlasGoal, type Destination } from "@/lib/atlas-navigation";

type State = { suggestion?: AtlasGoal; busy?: boolean; note?: string; choices?: Destination[]; target?: Destination; more?: boolean };
type Guide = {
  ask: (text: string, options?: { streamKey?: string; addressed?: boolean; attached?: boolean }) => boolean;
  show: (goal: AtlasGoal) => void;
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
  const switching = useRef(false);
  const ask: Guide["ask"] = (text, options = {}) => {
    if (disabled) return false;
    if (newDialogRequest(text)) {
      void personal({ text, streamKey: options.streamKey });
      return true;
    }
    if (options.attached) return false;
    if (
      options.streamKey &&
      !options.addressed &&
      !/^(?:открой|перейди|перенеси меня|перекинь меня|подсвети|open|go to|highlight) (?:#|(?:в )?(?:тред|пространство|раздел|настройки|контексты|поручения|уведомления|thread|space|settings|jobs)(?:\s|$))/iu.test(
        text.trim(),
      )
    )
      return false;
    const goal = atlasIntent(text);
    if (!goal) return false;
    if (options.streamKey && (goal.anchor === "attach" || goal.anchor === "attach-context")) {
      goal.page = undefined;
      if (goal.anchor === "attach") goal.anchor = "thread-attach";
    }
    if (goal.suggest && !/^(?:найди|find)\s/iu.test(text.trim())) {
      serial.current++;
      set({ suggestion: goal });
      return false;
    }
    void find(goal);
    return true;
  };
  const personal = async (source?: { text: string; streamKey?: string }) => {
    if (switching.current || disabled) return;
    const draft = drafts.get("personal");
    if (typeof draft === "string" && draft.trim() && (source?.streamKey || source?.text !== draft)) {
      set({ note: t("В личном диалоге есть черновик. Сначала сохраните или отправьте его.") });
      return;
    }
    if (blocked) {
      set({ note: t("Сначала завершите работу с вложениями в личном диалоге.") });
      return;
    }
    const id = ++serial.current;
    switching.current = true;
    const restore = capture();
    set({ busy: true });
    try {
      const result = await api()?.switchConversation();
      if (id !== serial.current) return;
      if (!result?.ok) {
        set({ note: result && result.error.code === "conflict" ? t("Дождитесь ответа помощника, затем переключайтесь.") : t("Не удалось переключить диалог.") });
        return;
      }
      // Consume just the submitted command after the server acknowledges the switch.
      // Preserve any replacement text typed while the request was pending.
      if (source?.streamKey) {
        const threads = drafts.get("threads") as Record<string, { text: string }> | undefined;
        if (threads?.[source.streamKey]?.text === source.text) {
          const remaining = { ...threads };
          delete remaining[source.streamKey];
          drafts.set("threads", remaining);
        }
      }
      origin.current = source?.streamKey || spaceId ? restore : undefined;
      drafts.delete("personal");
      clearDialog();
      set({ target: { title: t("Новый диалог"), goal: { anchor: "private-input", label: "Новый диалог" } } });
    } catch (e) {
      if (id === serial.current) fail(e);
    } finally {
      switching.current = false;
    }
  };
  useEffect(() => {
    if (!state?.target) return;
    const timer = setTimeout(close, 15000);
    return () => clearTimeout(timer);
  }, [state?.target]);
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
      if (key === "private-input") node.focus({ preventScroll: true });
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
  return <GuideContext.Provider value={{ ask, show: find, close, state, choose, personal: () => void personal(), back, drafts }}>{children}</GuideContext.Provider>;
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

// Only an explicit click can follow a suggestion in an Atlas answer. Free text
// never supplies an ID or a route. This also works for earlier Atlas replies.
export function NewDialogShortcut({ text }: { text: string }) {
  const guide = useAtlas(),
    t = useT();
  if (!guide || !/(?:новый диалог|new conversation)/iu.test(text)) return null;
  return (
    <button
      type="button"
      data-testid="atlas-new-dialog"
      disabled={guide.state?.busy}
      onClick={guide.personal}
      className="mt-2 inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-brand hover:bg-accent"
    >
      <LockKeyhole className="size-4" />
      {t("Новый диалог")} <ArrowRight className="size-4" />
    </button>
  );
}

export function AtlasFeedback({ inChat = false }: { inChat?: boolean }) {
  const g = useAtlas(),
    t = useT();
  const s = g?.state;
  if (!g || !s) return null;
  const target = s.target;
  if (inChat !== Boolean(s.choices || s.suggestion)) return null;
  const button = "inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm font-medium hover:bg-accent focus-visible:outline-brand";
  const title = target?.spaceId ? target.title : target?.goal.anchor === "sounds" ? t("Настройки пользователя") + " → " + t("Звуки") : t(target?.goal.label ?? "Атлас");
  return (
    <div data-testid="atlas-feedback" className="mx-auto w-full max-w-chat max-h-[33vh] shrink-0 overflow-y-auto px-3 py-1 text-sm text-muted-foreground">
      <div role="status" className="flex items-center gap-2">
        <span className="min-w-0 truncate">{s.busy ? t("Поиск…") : (s.note ?? (s.choices ? t("Куда перейти?") : target ? title : ""))}</span>
        {s.suggestion && (
          <button type="button" className={button + " text-brand"} onClick={() => g.show({ ...s.suggestion!, suggest: false })}>
            {t("Показать в Meridian")} · {t(s.suggestion.label)} <ArrowRight className="size-4" />
          </button>
        )}
        {target?.goal.anchor === "new-dialog" && (
          <button type="button" className={button} onClick={g.personal}>
            {t("Новый диалог")}
          </button>
        )}
        {g.back && (
          <button type="button" data-testid="atlas-back" className={button} onClick={g.back}>
            <ArrowLeft className="size-4" />
            {t("Назад")}
          </button>
        )}
        <button type="button" aria-label={t("Закрыть")} className={button + " ms-auto"} onClick={g.close}>
          <X className="size-4" />
        </button>
      </div>
      {s.choices?.map((d, i) => (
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
  );
}
