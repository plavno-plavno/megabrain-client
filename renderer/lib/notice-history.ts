import type { DirectContact } from "../../src/shared/direct";
import { z } from "zod";
import type { Item } from "./notice-queue";
import type { SpaceSummary } from "./api";

// Store navigation keys, never titles, participant names, message text or agent output.
// Rehydrate space references only after a fresh membership check.
const common = { id: z.string(), at: z.number(), state: z.enum(["read", "unread"]) };
const entry = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("message"), spaceId: z.string(), threadId: z.string(), messageId: z.string(), mentioned: z.boolean() }),
  z.object({ ...common, kind: z.literal("result") }),
  z.object({ ...common, kind: z.literal("direct"), org: z.number(), peer: z.string(), seq: z.number() }),
]);
const key = (account: string) => "meridian.inbox.v1/" + account;

export function loadHistory(account: string) {
  try {
    return z.array(entry).parse(JSON.parse(localStorage.getItem(key(account)) ?? "[]"));
  } catch {
    return [];
  }
}

export function restoreHistory(saved: ReturnType<typeof loadHistory>, spaces: SpaceSummary[], org?: number, peers?: DirectContact[]) {
  const membership = new Map(spaces.map((s) => [s.id, s.title]));
  const result: Item[] = [];
  for (const item of saved) {
    if (item.kind === "message") {
      const title = membership.get(item.spaceId);
      if (title) result.push({ ...item, author: title, preview: "" });
    } else if (item.kind === "result") result.push({ ...item, title: "", body: "" });
    else if (item.org === org) {
      const peer = peers?.find((p) => p.id === item.peer);
      if (peer && item.seq <= peer.seq) result.push({ ...item, author: peer.name ?? "", state: item.seq <= peer.seen ? "read" : item.state });
    }
  }
  return result;
}

export function saveHistory(account: string, items: Item[], pending: ReturnType<typeof loadHistory>) {
  try {
    const rows = items.flatMap((item) => {
      if (item.id.startsWith("review/") || item.kind === "invitation" || item.kind === "update") return [];
      return [entry.parse({ ...item, state: item.state === "read" ? "read" : "unread" })];
    });
    localStorage.setItem(key(account), JSON.stringify([...rows, ...pending]));
  } catch {
    /* Storage can be unavailable. */
  }
}
