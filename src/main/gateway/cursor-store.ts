import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** Курсор последнего обработанного события — непрозрачное значение, хранится в main на диске (design, решение 4). */
export interface CursorStore {
  get(): Promise<string | undefined>;
  set(cursor: string): Promise<void>;
  clear(): Promise<void>;
}

export function fileCursorStore(file: string): CursorStore {
  let cached: string | undefined;
  let loaded = false;
  return {
    async get() {
      if (!loaded) {
        cached = (await readFile(file, "utf8").catch(() => "")).trim() || undefined;
        loaded = true;
      }
      return cached;
    },
    async set(cursor) {
      cached = cursor;
      loaded = true;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(`${file}.tmp`, cursor, { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    },
    async clear() {
      cached = undefined;
      loaded = true;
      await writeFile(file, "", { mode: 0o600 }).catch(() => undefined);
    },
  };
}

export function memoryCursorStore(initial?: string): CursorStore {
  let c = initial;
  return {
    get: async () => c,
    set: async (x) => void (c = x),
    clear: async () => void (c = undefined),
  };
}
