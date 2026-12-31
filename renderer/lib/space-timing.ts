import type { DialogEvent } from "../../src/shared/dialog";

// Local Performance entries only. Never attach message contents, user IDs or space IDs.
const opening = new Map<string, number>();
const pending = new Map<string, number>();
const acknowledged = new Map<string, number>();

function remember(map: Map<string, number>, key: string, start: number) {
  if (map.size >= 100) map.delete(map.keys().next().value!);
  map.set(key, start);
}

export function measureSpace(name: string, start: number) {
  const key = "meridian.space." + name;
  if (typeof performance?.measure !== "function") return;
  if (performance.getEntriesByName(key).length >= 200) performance.clearMeasures(key);
  performance.measure(key, { start });
}

export function openingThread(key: string, start: number) {
  remember(opening, key, start);
}

export function historyReady(key: string) {
  const start = opening.get(key);
  if (start === undefined) return;
  opening.delete(key);
  measureSpace("history", start);
}

export function sending(stream: string) {
  remember(pending, stream, performance.now());
}

export function observeDelivery(stream: string, event: DialogEvent) {
  if (event.type === "stream.snapshot" || event.type === "thread.message") historyReady(stream);
  if (event.type === "local.user") {
    const start = pending.get(stream);
    if (start === undefined) return;
    pending.delete(stream);
    remember(acknowledged, event.id, start);
    measureSpace("local", start);
  }
  if (event.type === "thread.message") {
    const start = acknowledged.get(event.messageId);
    if (start !== undefined) {
      acknowledged.delete(event.messageId);
      measureSpace("echo", start);
    }
  }
}
