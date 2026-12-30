import type { ClientUpdate } from "../../src/shared/ui";
import type { SpaceSummary } from "@/lib/api";

export type Notice =
  | ({ kind: "update"; id: string } & ClientUpdate)
  | { kind: "invitation"; id: string; spaceId: string; title: string; inviter: string | null }
  | { kind: "message"; id: string; spaceId: string; threadId: string; messageId: string; author: string; preview: string; mentioned: boolean }
  | { kind: "result"; id: string; title: string; body: string };

export type Item = Notice & { at: number; state: "queued" | "unread" | "read" };
export type Action =
  | { type: "update"; update: ClientUpdate; at: number }
  | { type: "add"; notice: Exclude<Notice, { kind: "update" }>; at: number }
  | { type: "restore"; items: Item[]; spaces: string[] }
  | { type: "revoke"; spaceId: string }
  | { type: "expire" | "read"; id: string }
  | { type: "readAll" };

const MAX_HISTORY = 100;
const MAX_POPUPS = 8;

function append(items: Item[], incoming: Item): Item[] {
  if (items.some((item) => item.id === incoming.id)) return items;
  // Replace a burst from the same thread in place, keeping its position in the queue.
  if (incoming.kind === "message") {
    const index = items.findIndex(
      (item) => item.kind === "message" && item.state === "queued" && item.spaceId === incoming.spaceId && item.threadId === incoming.threadId && incoming.at - item.at < 4000,
    );
    if (index >= 0) return items.with(index, incoming);
  }
  const overflow = incoming.state === "queued" && items.filter((item) => item.state === "queued").length >= MAX_POPUPS;
  const next = [...items, overflow ? { ...incoming, state: "unread" as const } : incoming];
  if (next.length > MAX_HISTORY)
    next.splice(
      next.findIndex((item) => item.kind !== "update" && item.state !== "queued"),
      1,
    );
  return next;
}

export function noticeQueue(items: Item[], action: Action): Item[] {
  switch (action.type) {
    case "update": {
      const { version, phase } = action.update;
      const previous = items.find((item) => item.kind === "update");
      if (previous?.version === version && previous.phase === phase) return items;
      const next = items.filter((item) => item.kind !== "update");
      // A retry of a failed download updates the inbox quietly. Readiness always gets a fresh toast.
      const state = previous?.version === version && phase !== "ready" ? previous.state : "queued";
      if (state === "queued" && next.filter((i) => i.state === "queued").length >= MAX_POPUPS) {
        const last = next.findLastIndex((i) => i.state === "queued");
        next[last] = { ...next[last]!, state: "unread" };
      }
      return append(next, { kind: "update", id: "update/" + version, version, phase, at: action.at, state });
    }
    case "add":
      return append(items, { ...action.notice, at: action.at, state: "queued" });
    case "restore": {
      const invitations = new Map(action.items.map((item) => [item.id, item]));
      const active = new Set(action.spaces);
      const kept = items.filter((item) => !("spaceId" in item) || (active.has(item.spaceId) && (item.kind !== "invitation" || invitations.has(item.id))));
      const refreshed = kept.map((item) => {
        const match = invitations.get(item.id);
        return match ? { ...match, state: item.state } : item;
      });
      const existing = new Set(refreshed.map((item) => item.id));
      return action.items.filter((item) => !existing.has(item.id)).reduce(append, refreshed);
    }
    case "revoke":
      return items.filter((item) => !("spaceId" in item) || item.spaceId !== action.spaceId);
    case "readAll":
      return items.map((item) => ({ ...item, state: "read" }));
    case "read":
    case "expire":
      return items.map((item) => (item.id !== action.id || item.state === "read" ? item : { ...item, state: action.type === "read" ? "read" : "unread" }));
  }
}

// Keep only membership keys and read state on disk. Names, titles and messages
// stay in memory and are restored only from an authenticated list of current spaces.
export function invitations(spaces: SpaceSummary[], storageKey: string, now: number): Item[] {
  let previous: Record<string, unknown> | null = null;
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "null");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) previous = stored;
  } catch {
    /* Storage may be unavailable. */
  }
  const result: Item[] = [];
  for (const space of spaces) {
    const invite = space.invitation;
    if (!invite || space.status !== "active") continue;
    const id = `invite/${space.id}/${invite.id}`;
    const at = Date.parse(invite.addedAt);
    if (!Number.isFinite(at)) continue;
    const saved = previous?.[id];
    // On first install, existing memberships are history, not a burst of invitations.
    const state = saved === "read" || saved === "unread" || saved === "queued" ? saved : !previous && now - at > 15 * 60_000 ? "read" : "queued";
    result.push({ kind: "invitation", id, at, state, spaceId: space.id, title: space.title, inviter: invite.inviter });
  }
  return result.sort((a, b) => a.at - b.at);
}
