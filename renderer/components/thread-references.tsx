import { ATLAS_ID } from "./agent-recipients";
import { OrchestratorAvatar } from "./user-avatar";
import { MascotText } from "./ui/mascot-emoji";
import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Bot, Hash, Layers, UserRound } from "lucide-react";
import type { SpaceAgentView, SpaceMemberView, SpaceSummary, ThreadSummary } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type Reference = {
  kind: "agent" | "user" | "thread" | "space";
  id: string;
  label: string;
  detail?: string;
  token: string;
};

export function referenceIndex(agents: readonly SpaceAgentView[], members: readonly SpaceMemberView[], threads: readonly ThreadSummary[], spaces: readonly SpaceSummary[], atlasName: string) {
  const index = new Map<string, Reference>();
  function add(ref: Reference) {
    index.set(ref.token, ref);
  }
  add({ kind: "agent", id: ATLAS_ID, label: atlasName, token: "@harness", detail: "@Atlas" });
  for (const a of agents) {
    if (a.agentId === ATLAS_ID) continue;
    if (a.status === "active") add({ kind: "agent", id: a.agentId, label: a.title, token: "@" + a.agentId });
  }
  for (const m of members) {
    if (!m.active) continue;
    const id = (m.ref ?? m.userId).replace(/^user:/, "");
    add({ kind: "user", id: m.userId, label: m.name, detail: [m.departmentPath || m.departmentName, m.email].filter(Boolean).join(" · "), token: "@user:" + id });
  }
  for (const th of threads) add({ kind: "thread", id: th.id, label: th.title, token: "#thread:" + th.id });
  for (const sp of spaces) {
    if (sp.status === "active") add({ kind: "space", id: sp.id, label: sp.title, token: "#space:" + sp.id });
  }
  return index;
}

// Keep readable names in the textarea, but send stable IDs. Edits inside a
// reference turn it into plain text, including when two people share a name.
export type DraftReference = { start: number; end: number; token: string };
export function editReferences(before: string, after: string, refs: DraftReference[], caret: number) {
  if (!refs.length || before === after) return refs;
  const delta = after.length - before.length;
  let start = 0;
  while (start < caret && start < before.length && before[start] === after[start]) start++;
  let end = before.length;
  while (end > start && end + delta > caret && before[end - 1] === after[end + delta - 1]) end--;
  return refs.flatMap((ref) => {
    if (ref.end <= start) return [ref];
    if (ref.start >= end) return [{ ...ref, start: ref.start + delta, end: ref.end + delta }];
    return [];
  });
}

export function encodeReferences(text: string, refs: DraftReference[]) {
  for (const ref of refs.toSorted((a, b) => b.start - a.start)) {
    text = text.slice(0, ref.start) + ref.token + text.slice(ref.end);
  }
  return text;
}

const icons = { agent: Bot, user: UserRound, thread: Hash, space: Layers };
const display = (ref: Reference) => (ref.kind === "agent" && ref.id !== ATLAS_ID ? ref.token : ref.token[0] + ref.label);

export function useReferencePicker(
  index: ReadonlyMap<string, Reference>,
  text: string,
  currentSpace: string,
  currentThread: string,
  insert: (start: number, end: number, label: string, token?: string) => void,
) {
  const t = useT();
  const [caret, setCaret] = useState<number | null>(null);
  const [selected, setSelected] = useState(0);
  const active = useRef<HTMLButtonElement>(null);
  const match = caret === null ? null : /(?:^|\s)([@#])([^\s@#]*)$/u.exec(text.slice(0, caret));
  const query = match?.[2]?.toLowerCase();
  const options =
    query === undefined
      ? []
      : [...index.values()].filter(
          (item) =>
            item.token.startsWith(match![1]!) &&
            !(item.kind === "thread" && item.id === currentThread) &&
            !(item.kind === "space" && item.id === currentSpace) &&
            [item.label, item.detail, item.id].some((v) => v?.toLowerCase().includes(query)),
        );
  const current = selected < options.length ? selected : 0;
  const update = (pos: number | null) => {
    setCaret(pos);
    setSelected(0);
  };
  const choose = (item: Reference) => {
    if (caret === null || query === undefined) return;
    insert(caret - match![2]!.length - 1, caret, display(item), item.kind === "agent" && item.id !== ATLAS_ID ? undefined : item.token);
    update(null);
  };
  useEffect(() => {
    active.current?.scrollIntoView?.({ block: "nearest" });
  }, [current, query]);
  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!options.length || e.shiftKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return false;
    if (e.key === "Escape") update(null);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") setSelected((current + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    else if (e.key === "Enter" || e.key === "Tab") {
      const option = options[current]!;
      if (e.key === "Enter" && option.kind === "agent" && query === option.id) return false;
      choose(option);
    } else return false;
    e.preventDefault();
    return true;
  }
  const menu = options.length ? (
    <div data-testid="mention-popover" className="mb-2 max-h-56 overflow-y-auto rounded-2xl border border-border bg-card p-1.5 shadow-lg">
      {options.map((item, i) => {
        const Icon = icons[item.kind];
        return (
          <button
            key={item.token}
            type="button"
            ref={current === i ? active : undefined}
            data-testid="mention-option"
            data-kind={item.kind}
            data-agent-id={item.kind === "agent" ? item.id : undefined}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => choose(item)}
            className={cn("flex w-full items-center gap-2 rounded-xl px-3 py-2 text-start text-sm hover:bg-accent", current === i && "bg-brand/10")}
          >
            {item.kind === "agent" && item.id === ATLAS_ID ? <OrchestratorAvatar size="sm" /> : <Icon className="size-4 shrink-0 text-brand" />}
            <span className="truncate font-medium">{item.label}</span>
            <span className="ms-auto truncate text-xs text-muted-foreground">
              {item.kind === "space" ? t("Пространство") : item.kind === "thread" ? t("Тред") : item.detail || item.token}
            </span>
          </button>
        );
      })}
    </div>
  ) : null;
  return { menu, update, keyDown };
}

export function ReferenceText({ text, index, onOpen }: { text: string; index: ReadonlyMap<string, Reference>; onOpen?: (ref: Reference) => void }) {
  // Labels and actions come only from the reader's own accessible lists.
  const parts = text.split(/(?<![\p{L}\p{N}_])(@harness(?![\p{L}\p{N}_-])|@user:[\w.:-]+|#(?:space|thread):[\w:-]+)/gu);
  return parts.map((part, i) => {
    const token = part.replace(/[.:]+$/, "");
    const ref = i % 2 ? index.get(token) : undefined;
    if (ref?.kind === "agent" && ref.id === ATLAS_ID) return <span key={i} className="font-medium text-brand">{display(ref)}</span>;
    if (!ref || !onOpen) return <MascotText key={i} text={part} />;
    return (
      <Fragment key={i}>
        <button
          type="button"
          data-testid="thread-reference"
          data-kind={ref.kind}
          title={ref.detail}
          className="rounded-md bg-brand/10 px-1 font-medium text-brand hover:bg-brand/20 hover:underline"
          onClick={() => onOpen(ref)}
        >
          {display(ref)}
        </button>
        {part.slice(token.length)}
      </Fragment>
    );
  });
}
