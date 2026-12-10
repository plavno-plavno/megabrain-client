import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { PERSONAL_STREAM_KEY } from "../../shared/spaces.js";

/** Курсор последнего обработанного события — непрозрачное значение, хранится в main на диске (design, решение 4). */
export interface CursorStore {
  get(): Promise<string | undefined>;
  set(cursor: string): Promise<void>;
  clear(): Promise<void>;
}

/** Расширенный хранилище курсоров: раздельные позиции для `"personal"` и тредов общих пространств. */
export interface MultiCursorStore extends CursorStore {
  getFor(streamKey: string): Promise<string | undefined>;
  setFor(streamKey: string, cursor: string): Promise<void>;
  clearFor(streamKey: string): Promise<void>;
  keys(): Promise<string[]>;
}

interface StoredCursors {
  readonly format: 1;
  readonly cursors: Record<string, string>;
}

const DEFAULT_MAX_KEYS = 200;

function pruneCursors(map: Map<string, string>, maxKeys: number): void {
  if (map.size <= maxKeys) return;
  for (const key of [...map.keys()]) {
    if (map.size <= maxKeys) break;
    if (key === PERSONAL_STREAM_KEY) continue;
    map.delete(key);
  }
}

export function fileMultiCursorStore(file: string, maxKeys = DEFAULT_MAX_KEYS): MultiCursorStore {
  const cursors = new Map<string, string>();
  let loaded = false;

  const load = async () => {
    if (loaded) return;
    const raw = (await readFile(file, "utf8").catch(() => "")).trim();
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
        // невалидный JSON: падаем в обратную миграцию строки курсора ниже
      }
    }
    // Обратная миграция прежнего одиночного строкового курсора в ключ "personal".
    cursors.set(PERSONAL_STREAM_KEY, raw);
  };

  const persist = async () => {
    pruneCursors(cursors, maxKeys);
    const payload: StoredCursors = { format: 1, cursors: Object.fromEntries(cursors.entries()) };
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(payload), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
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
      await persist();
    },
    clear: async () => {
      await load();
      cursors.delete(PERSONAL_STREAM_KEY);
      await persist();
    },
    getFor: async (streamKey) => {
      await load();
      return cursors.get(streamKey);
    },
    setFor: async (streamKey, cursor) => {
      await load();
      // Обновление порядка LRU: удаляем и вставляем заново в конец Map.
      cursors.delete(streamKey);
      cursors.set(streamKey, cursor);
      await persist();
    },
    clearFor: async (streamKey) => {
      await load();
      cursors.delete(streamKey);
      await persist();
    },
    keys: async () => {
      await load();
      return [...cursors.keys()];
    },
  };
}

export function fileCursorStore(file: string): MultiCursorStore {
  return fileMultiCursorStore(file);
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
  };
}

export function memoryCursorStore(initial?: string): MultiCursorStore {
  return memoryMultiCursorStore(initial);
}

export function asMultiCursorStore(store: CursorStore): MultiCursorStore {
  if ("getFor" in store && typeof (store as MultiCursorStore).getFor === "function") {
    return store as MultiCursorStore;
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
  };
}
