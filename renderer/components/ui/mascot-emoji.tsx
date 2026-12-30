import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from "react";
import { Smile } from "lucide-react";
import { useT } from "@/lib/i18n";

const EmojiLibrary = lazy(() => import("./emoji-library"));
const icons = new Map([
  ["👋", "wave"],
  ["❤️", "love"],
  ["😂", "laugh"],
  ["🤔", "think"],
  ["🥳", "party"],
  ["👍", "like"],
  ["⭐", "star"],
  ["😮", "wow"],
  ["💻", "work"],
  ["✅", "done"],
]);
const emoji = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const candidate = /[👋❤😂🤔🥳👍⭐😮💻✅]/u;

// Keep the wire format, copied text, skin tones and joined emoji intact.
export function MascotText({ text }: { text: string }) {
  if (!candidate.test(text)) return text;
  const parts = [];
  const trimmed = text.trim();
  let last = 0;
  for (const { index, segment } of emoji.segment(text)) {
    const name = icons.get(segment);
    if (!name) continue;
    if (last < index) parts.push(text.slice(last, index));
    parts.push(
      <span key={index} className={`relative inline-block align-middle ${trimmed === segment ? "size-20" : "size-8"}`}>
        <span className="absolute inset-0 text-transparent">{segment}</span>
        <img alt="" draggable={false} className="pointer-events-none size-full" src={`/media/emoji-${name}.webp`} />
      </span>,
    );
    last = index + segment.length;
  }
  parts.push(text.slice(last));
  return parts;
}

export function EmojiPicker({ input, onInsert }: { input: RefObject<HTMLTextAreaElement | null>; onInsert: (value: string, caret: number) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  const insert = (symbol: string) => {
    const el = input.current;
    if (!el) return;
    const pos = el.selectionStart + symbol.length;
    onInsert(el.value.slice(0, el.selectionStart) + symbol + el.value.slice(el.selectionEnd), pos);
    setOpen(false);
    requestAnimationFrame(() => {
      if (el.isConnected) {
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  };
  const title = t("Эмодзи");
  return (
    <div
      className="relative shrink-0"
      ref={root}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={title}
        title={title}
        data-testid="emoji-trigger"
        aria-expanded={open}
        className="grid size-9 place-items-center rounded-full text-muted-foreground hover:bg-accent aria-expanded:bg-accent"
        onClick={() => setOpen(!open)}
      >
        <Smile className="size-5" />
      </button>
      {open && (
        <div
          role="group"
          aria-label={title}
          data-testid="emoji-palette"
          className="absolute bottom-full start-[-3.5rem] z-40 mb-3 w-80 max-w-[min(88vw,90cqw)] rounded-2xl border border-border bg-popover p-3 text-popover-foreground shadow-xl"
        >
          <p className="mb-2 px-1 text-sm font-semibold">{title}</p>
          <div className="grid grid-cols-10 gap-0.5">
            {[...icons].map(([symbol, name]) => (
              <button
                type="button"
                key={name}
                data-emoji={name}
                className="aspect-square rounded-lg p-0.5 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => insert(symbol)}
              >
                <img alt={symbol} draggable={false} src={`/media/emoji-${name}.webp`} className="size-full motion-safe:transition-transform motion-safe:hover:scale-110" />
              </button>
            ))}
          </div>
          <Suspense fallback={null}>
            <EmojiLibrary insert={insert} />
          </Suspense>
        </div>
      )}
    </div>
  );
}
