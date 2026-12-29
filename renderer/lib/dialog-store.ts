import { useCallback, useSyncExternalStore } from "react";
import { applyDialogEvent, emptyDialog, type DialogEvent, type DialogItem, type DialogState, type Task } from "../../src/shared/dialog";
import { PERSONAL_STREAM_KEY } from "../../src/shared/spaces";
import type { UiSnapshot } from "./api";

const EMPTY_DIALOG: DialogState = emptyDialog();
const EMPTY_ITEMS: readonly DialogItem[] = [];

function extractPageBuilds(items: readonly DialogItem[], prev: readonly DialogItem[] | undefined): readonly DialogItem[] {
  const next = items.filter((it) => it.kind === "page_progress");
  if (next.length === 0) return EMPTY_ITEMS;
  if (prev && prev.length === next.length && prev.every((item, idx) => item === next[idx])) {
    return prev;
  }
  return next;
}

/**
 * External per-stream dialog store backed by `useSyncExternalStore`.
 * Updates to one `streamKey` notify ONLY listeners subscribed to that exact `streamKey`,
 * preventing token streaming in one thread/dialog from re-rendering the root App shell,
 * sidebar, composer, or inactive screens.
 */
export class DialogStore {
  private readonly dialogs = new Map<string, DialogState>([[PERSONAL_STREAM_KEY, EMPTY_DIALOG]]);
  private readonly pageBuilds = new Map<string, readonly DialogItem[]>([[PERSONAL_STREAM_KEY, EMPTY_ITEMS]]);
  private readonly listeners = new Map<string, Set<() => void>>();
  private readonly pendingNotify = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  get(streamKey: string = PERSONAL_STREAM_KEY): DialogState {
    return this.dialogs.get(streamKey) ?? EMPTY_DIALOG;
  }

  getPageBuilds(streamKey: string = PERSONAL_STREAM_KEY): readonly DialogItem[] {
    return this.pageBuilds.get(streamKey) ?? EMPTY_ITEMS;
  }

  private setDialog(streamKey: string, next: DialogState): void {
    this.dialogs.set(streamKey, next);
    this.pageBuilds.set(streamKey, extractPageBuilds(next.items, this.pageBuilds.get(streamKey)));
  }

  subscribe(streamKey: string, listener: () => void): () => void {
    let set = this.listeners.get(streamKey);
    if (!set) {
      set = new Set();
      this.listeners.set(streamKey, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(streamKey);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(streamKey);
    };
  }

  private notify(streamKey: string): void {
    this.pendingNotify.delete(streamKey);
    const set = this.listeners.get(streamKey);
    if (!set || set.size === 0) return;
    for (const listener of [...set]) {
      listener();
    }
  }

  private scheduleNotify(streamKey: string): void {
    this.pendingNotify.add(streamKey);
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushPending();
    }, 0);
  }

  flushPending(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pendingNotify.size === 0) return;
    const keys = [...this.pendingNotify];
    this.pendingNotify.clear();
    for (const key of keys) {
      this.notify(key);
    }
  }

  applySnapshot(snap: Pick<UiSnapshot, "dialog" | "dialogs">): void {
    const incoming: Record<string, DialogState> = {
      [PERSONAL_STREAM_KEY]: snap.dialog,
      ...(snap.dialogs ?? {}),
    };
    const changed = new Set<string>(this.pendingNotify);
    this.pendingNotify.clear();
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    for (const key of this.dialogs.keys()) {
      if (!(key in incoming)) {
        this.dialogs.delete(key);
        this.pageBuilds.delete(key);
        changed.add(key);
      }
    }
    for (const [key, value] of Object.entries(incoming)) {
      if (this.dialogs.get(key) !== value) {
        this.setDialog(key, value);
        changed.add(key);
      }
    }
    for (const key of changed) {
      this.notify(key);
    }
  }

  applyEvent(streamKey: string | undefined, event: DialogEvent): DialogState {
    const key = streamKey ?? PERSONAL_STREAM_KEY;
    const prev = this.dialogs.get(key) ?? EMPTY_DIALOG;
    const next = applyDialogEvent(prev, event);
    if (next !== prev) {
      this.setDialog(key, next);
      this.notify(key);
    }
    return next;
  }

  /**
   * Applies an incoming IPC dialog event immediately to the store map, while coalescing
   * `useSyncExternalStore` listener notifications into a single macrotask flush (`setTimeout(0)`).
   * Prevents burst history replays (e.g. 300 messages on `space.subscribe`) from triggering 300
   * synchronous React `SyncLane` commits that starve pending `DefaultLane` work (React error #185).
   */
  applyEventCoalesced(streamKey: string | undefined, event: DialogEvent): DialogState {
    const key = streamKey ?? PERSONAL_STREAM_KEY;
    const prev = this.dialogs.get(key) ?? EMPTY_DIALOG;
    const next = applyDialogEvent(prev, event);
    if (next !== prev) {
      this.setDialog(key, next);
      this.scheduleNotify(key);
    }
    return next;
  }

  setThreadDialog(streamKey: string, dialog: DialogState): void {
    const existing = this.dialogs.get(streamKey);
    const next = dialog.items.length === 0 && existing && existing.items.length > 0 ? existing : dialog;
    if (next !== existing) {
      this.setDialog(streamKey, next);
      this.notify(streamKey);
    } else if (this.pendingNotify.has(streamKey)) {
      this.notify(streamKey);
    }
  }

  reset(streamKey?: string): void {
    if (streamKey) {
      this.pendingNotify.delete(streamKey);
      const prev = this.dialogs.get(streamKey);
      if (streamKey === PERSONAL_STREAM_KEY) {
        if (prev === EMPTY_DIALOG) return;
        this.setDialog(PERSONAL_STREAM_KEY, EMPTY_DIALOG);
        this.notify(PERSONAL_STREAM_KEY);
        return;
      }
      if (!this.dialogs.has(streamKey)) return;
      this.dialogs.delete(streamKey);
      this.pageBuilds.delete(streamKey);
      this.notify(streamKey);
      return;
    }

    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.pendingNotify.clear();
    const keys = new Set<string>([...this.dialogs.keys(), ...this.listeners.keys()]);
    this.dialogs.clear();
    this.pageBuilds.clear();
    this.setDialog(PERSONAL_STREAM_KEY, EMPTY_DIALOG);
    for (const key of keys) {
      this.notify(key);
    }
  }
}

export const dialogStore = new DialogStore();

export function useDialogStream(streamKey: string, store: DialogStore = dialogStore): DialogState {
  const subscribe = useCallback((onStoreChange: () => void) => store.subscribe(streamKey, onStoreChange), [store, streamKey]);
  const getSnapshot = useCallback(() => store.get(streamKey), [store, streamKey]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes only to the `tasks` map of a stream. Because streaming `assistant.delta` events
 * keep `DialogState.tasks` referentially unchanged, sidebar active-task widgets do not re-render
 * while tokens stream.
 */
export function useDialogTasks(streamKey: string = PERSONAL_STREAM_KEY, store: DialogStore = dialogStore): Readonly<Record<string, Task>> {
  const subscribe = useCallback((onStoreChange: () => void) => store.subscribe(streamKey, onStoreChange), [store, streamKey]);
  const getSnapshot = useCallback(() => store.get(streamKey).tasks, [store, streamKey]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes only to `page_progress` items of a stream with structural reference caching so
 * regular text streaming does not re-render page-build preview hosts.
 */
export function useDialogPageBuilds(streamKey: string = PERSONAL_STREAM_KEY, store: DialogStore = dialogStore): readonly DialogItem[] {
  const subscribe = useCallback((onStoreChange: () => void) => store.subscribe(streamKey, onStoreChange), [store, streamKey]);
  const getSnapshot = useCallback(() => store.getPageBuilds(streamKey), [store, streamKey]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
