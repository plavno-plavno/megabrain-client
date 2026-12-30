import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { SmilePlus } from "lucide-react";
import { reactionEmoji, type ReactionEmoji } from "../../src/shared/interactions";
import { messageRef, useActions, type Row } from "./message-actions";
import { useT } from "@/lib/i18n";

function useReaction(item: Row) {
  const c = useActions();
  const mine = item.reactions?.items.find((r) => r.actor === c?.self)?.emoji;
  const select = (emoji: ReactionEmoji) => {
    if (!c || c.busy || c.viewer) return;
    void c.run({ ...messageRef(item, !!c.target), op: "react", emoji: mine === emoji ? null : emoji }, item);
  };
  return { c, mine, select };
}

export function ReactionButton({ item }: { item: Row }) {
  const t = useT(),
    { c, mine, select } = useReaction(item);
  const [open, set] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const anchor = trigger.current;
    const el = panel.current;
    if (!open || !anchor || !el) return;
    const scroll = anchor.closest(".overflow-y-auto, [data-testid=feed], .preview-split");
    function position() {
      if (!anchor || !el) return;
      const bounds = scroll?.getBoundingClientRect();
      const left = (bounds?.left ?? 0) + 6,
        right = (bounds?.right ?? window.innerWidth) - 6;
      const box = anchor.getBoundingClientRect();
      el.style.maxWidth = Math.max(120, right - left) + "px";
      const x = Math.max(left, Math.min(right - el.offsetWidth, box.left + box.width / 2 - el.offsetWidth / 2));
      el.style.left = x - box.left + "px";
      const above = box.top - (bounds?.top ?? 0),
        below = (bounds?.bottom ?? window.innerHeight) - box.bottom;
      const up = below < el.scrollHeight + 8 && above > below;
      el.style.maxHeight = Math.max(68, (up ? above : below) - 8) + "px";
      el.style.top = up ? "auto" : "calc(100% + 4px)";
      el.style.bottom = up ? "calc(100% + 4px)" : "auto";
    }
    position();
    window.addEventListener("resize", position);
    scroll?.addEventListener("scroll", position);
    return () => {
      window.removeEventListener("resize", position);
      scroll?.removeEventListener("scroll", position);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) set(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, [open]);
  if (!c || c.viewer) return null;
  return (
    <div
      className="relative inline-flex"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          set(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={t("Реакции")}
        title={t("Реакции")}
        aria-expanded={open}
        className="rounded-lg p-1 hover:bg-accent hover:text-foreground"
        onClick={() => {
          set(!open);
        }}
      >
        <SmilePlus size={16} />
      </button>
      {open && (
        <div
          role="group"
          aria-label={t("Реакции")}
          ref={panel}
          className="absolute z-40 grid w-72 grid-cols-8 overflow-y-auto overscroll-contain rounded-2xl border border-border bg-popover p-2 text-xl shadow-xl"
        >
          {reactionEmoji.map((emoji) => (
            <button
              key={emoji}
              type="button"
              aria-pressed={emoji === mine}
              disabled={c.busy}
              className="grid aspect-square place-items-center rounded-xl hover:bg-accent aria-pressed:bg-brand/20 motion-safe:transition-transform motion-safe:hover:scale-125"
              onClick={() => {
                select(emoji);
                set(false);
                trigger.current?.focus();
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
export default function ReactionCounts({ item }: { item: Row }) {
  const t = useT(),
    { c, mine, select } = useReaction(item);
  if (!item.reactions?.items.length) return null;
  const groups = new Map<ReactionEmoji, string[]>();
  for (const { actor, name, emoji } of item.reactions.items) {
    const names = groups.get(emoji) ?? [];
    names.push(actor === c?.self ? t("Вы") : actor === "agent:harness" ? t("Атлас") : name);
    groups.set(emoji, names);
  }
  return (
    <div data-testid="reactions" className="mt-1.5 flex flex-wrap gap-1">
      {[...groups].map(([emoji, names]) => (
        <button
          key={emoji}
          type="button"
          title={names.join(", ")}
          aria-label={emoji + " " + names.join(", ")}
          aria-pressed={emoji === mine}
          disabled={!c || c.viewer || c.busy}
          className="inline-flex items-center gap-1 rounded-full border border-border bg-background/70 px-2 py-0.5 text-sm leading-5 enabled:hover:bg-accent aria-pressed:border-brand/60 aria-pressed:bg-brand/15"
          onClick={() => select(emoji)}
        >
          <span>{emoji}</span>
          <span className="max-w-32 truncate text-xs font-medium">{names.length === 1 ? names[0] : names.length}</span>
        </button>
      ))}
    </div>
  );
}
