import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PERSONAL_STREAM_KEY } from "../../shared/spaces.js";

/** Cursor of the last processed event — opaque value persisted on disk by main (design, decision 4). */
export interface CursorStore {
  get(): Promise<string | undefined>;
  set(cursor: string): Promise<void>;
  clear(): Promise<void>;
  flush?(): Promise<void>;
}

/** Extended cursor store: separate positions for `"personal"` and shared space threads. */
export interface MultiCursorStore extends CursorStore {
  getFor(streamKey: string): Promise<string | undefined>;
  setFor(streamKey: string, cursor: string): Promise<void>;
  clearFor(streamKey: string): Promise<void>;
  keys(): Promise<string[]>;
  flush(): Promise<void>;
}

export interface CursorStoreIo {
  readonly mkdir: typeof mkdir;
  readonly readFile: typeof readFile;
  readonly rename: typeof rename;
  readonly unlink: typeof unlink;
  readonly writeFile: typeof writeFile;
}

export interface FileMultiCursorStoreOptions {
  readonly maxKeys?: number;
  readonly debounceMs?: number;
  readonly io?: Partial<CursorStoreIo>;
}

interface StoredCursors {
  readonly format: 1;
  readonly cursors: Record<string, string>;
}

const DEFAULT_MAX_KEYS = 200;
export const DEFAULT_CURSOR_DEBOUNCE_MS = 750;

let globalTmpSeq = 0;

function pruneCursors(map: Map<string, string>, maxKeys: number): void {
  if (map.size <= maxKeys) return;
  for (const key of [...map.keys()]) {
    if (map.size <= maxKeys) break;
    if (key === PERSONAL_STREAM_KEY) continue;
    map.delete(key);
  }
}

export function fileMultiCursorStore(
  file: string,
  maxKeysOrOptions: number | FileMultiCursorStoreOptions = DEFAULT_MAX_KEYS,
): MultiCursorStore {
  const opts: FileMultiCursorStoreOptions =
    typeof maxKeysOrOptions === "number" ? { maxKeys: maxKeysOrOptions } : maxKeysOrOptions;
  const maxKeys = opts.maxKeys ?? DEFAULT_MAX_KEYS;
  const debounceMs = Math.max(0, opts.debounceMs ?? DEFAULT_CURSOR_DEBOUNCE_MS);
  const io: CursorStoreIo = {
    mkdir: opts.io?.mkdir ?? mkdir,
    readFile: opts.io?.readFile ?? readFile,
    rename: opts.io?.rename ?? rename,
    unlink: opts.io?.unlink ?? unlink,
    writeFile: opts.io?.writeFile ?? writeFile,
  };

  const cursors = new Map<string, string>();
  let loaded = false;
  let loadPromise: Promise<void> | undefined;
  let dirCreated = false;
  let dirty = false;
  let timer: NodeJS.Timeout | undefined;
  let flushPromise: Promise<void> | undefined;

  const load = async (): Promise<void> => {
    if (loaded) return;
    if (!loadPromise) {
      loadPromise = (async () => {
        const raw = (await io.readFile(file, "utf8").catch(() => "")).trim();
        loaded = true;
        if (!raw) return;
        if (raw.startsWith("{")) {
          try {
            const parsed = JSON.parse(raw) as Partial<StoredCursors>;
            if (parsed && parsed.cursors && typeof parsed.cursors === "object") {
              for (const [k, v] of Object.entries(parsed.cursors)) {
                if (typeof v === "string" && v.length > 0) cursors.set(k, v);
              }
              pruneCursors(cursors, maxKeys);
              return;
            }
          } catch {
            // invalid JSON: fall back to legacy cursor string migration below
          }
        }
        // Backward migration of the legacy single-string cursor into the "personal" key.
        cursors.set(PERSONAL_STREAM_KEY, raw);
      })();
    }
    await loadPromise;
  };

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const writeOnce = async (): Promise<void> => {
    pruneCursors(cursors, maxKeys);
    const payload: StoredCursors = { format: 1, cursors: Object.fromEntries(cursors.entries()) };
    const serialized = JSON.stringify(payload);
    const tmpFile = `${file}.${process.pid}.${++globalTmpSeq}.tmp`;
    try {
      if (!dirCreated) {
        await io.mkdir(dirname(file), { recursive: true });
        dirCreated = true;
      }
      try {
        await io.writeFile(tmpFile, serialized, { mode: 0o600 });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") {
          await io.mkdir(dirname(file), { recursive: true });
          dirCreated = true;
          await io.writeFile(tmpFile, serialized, { mode: 0o600 });
        } else {
          throw err;
        }
      }
      await io.rename(tmpFile, file);
    } catch (err) {
      await io.unlink(tmpFile).catch(() => undefined);
      throw err;
    }
  };

  const flush = async (): Promise<void> => {
    clearTimer();
    if (!dirty && !flushPromise) return;
    if (!flushPromise) {
      flushPromise = (async () => {
        try {
          while (dirty) {
            clearTimer();
            dirty = false;
            try {
              await writeOnce();
            } catch (err) {
              dirty = true;
              throw err;
            }
          }
        } finally {
          flushPromise = undefined;
        }
      })();
    }
    await flushPromise;
  };

  const schedule = (): void => {
    dirty = true;
    if (timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      void flush().catch(() => undefined);
    }, debounceMs);
    timer.unref?.();
  };

  return {
    get: async () => {
      await load();
      return cursors.get(PERSONAL_STREAM_KEY);
    },
    set: async (cursor) => {
      await load();
      cursors.delete(PERSONAL_STREAM_KEY);
      cursors.set(PERSONAL_STREAM_KEY, cursor);
      pruneCursors(cursors, maxKeys);
      schedule();
    },
    clear: async () => {
      await load();
      cursors.delete(PERSONAL_STREAM_KEY);
      schedule();
    },
    getFor: async (streamKey) => {
      await load();
      return cursors.get(streamKey);
    },
    setFor: async (streamKey, cursor) => {
      await load();
      // Update LRU order: delete and re-insert at the end of the Map.
      cursors.delete(streamKey);
      cursors.set(streamKey, cursor);
      pruneCursors(cursors, maxKeys);
      schedule();
    },
    clearFor: async (streamKey) => {
      await load();
      cursors.delete(streamKey);
      schedule();
    },
    keys: async () => {
      await load();
      return [...cursors.keys()];
    },
    flush,
  };
}

export function fileCursorStore(file: string, options?: FileMultiCursorStoreOptions): MultiCursorStore {
  return fileMultiCursorStore(file, options);
}

export function memoryMultiCursorStore(initial?: string | Record<string, string>, maxKeys = DEFAULT_MAX_KEYS): MultiCursorStore {
  const cursors = new Map<string, string>();
  if (typeof initial === "string" && initial) cursors.set(PERSONAL_STREAM_KEY, initial);
  else if (initial && typeof initial === "object") {
    for (const [k, v] of Object.entries(initial)) if (v) cursors.set(k, v);
  }
  return {
    get: async () => cursors.get(PERSONAL_STREAM_KEY),
    set: async (x) => {
      cursors.delete(PERSONAL_STREAM_KEY);
      cursors.set(PERSONAL_STREAM_KEY, x);
      pruneCursors(cursors, maxKeys);
    },
    clear: async () => void cursors.delete(PERSONAL_STREAM_KEY),
    getFor: async (k) => cursors.get(k),
    setFor: async (k, x) => {
      cursors.delete(k);
      cursors.set(k, x);
      pruneCursors(cursors, maxKeys);
    },
    clearFor: async (k) => void cursors.delete(k),
    keys: async () => [...cursors.keys()],
    flush: async () => undefined,
  };
}

export function memoryCursorStore(initial?: string): MultiCursorStore {
  return memoryMultiCursorStore(initial);
}

export function asMultiCursorStore(store: CursorStore): MultiCursorStore {
  if ("getFor" in store && typeof (store as MultiCursorStore).getFor === "function") {
    const multi = store as MultiCursorStore;
    if (typeof multi.flush === "function") return multi;
    return {
      ...multi,
      flush: async () => undefined,
    };
  }
  return {
    get: () => store.get(),
    set: (c) => store.set(c),
    clear: () => store.clear(),
    getFor: async (k) => (k === PERSONAL_STREAM_KEY ? store.get() : undefined),
    setFor: async (k, c) => {
      if (k === PERSONAL_STREAM_KEY) await store.set(c);
    },
    clearFor: async (k) => {
      if (k === PERSONAL_STREAM_KEY) await store.clear();
    },
    keys: async () => ((await store.get()) ? [PERSONAL_STREAM_KEY] : []),
    flush: () => store.flush?.() ?? Promise.resolve(),
  };
}
