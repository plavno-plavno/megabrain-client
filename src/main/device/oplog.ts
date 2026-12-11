/**
 * Local operation audit log (tasks 7.5, 8.9): timestamp, tool, path, outcome, denial reason, duration.
 * Contains no file contents, search arguments, or download links. Stored in profile, capped by entry count.
 */
import { appendFileSync, chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";

export interface OpEntry {
  readonly at: string;
  readonly callId: string;
  readonly tool: string;
  /** Folder and relative path within it; null if path is omitted or rejected before parsing. */
  readonly root?: string;
  readonly path?: string;
  readonly outcome: "ok" | "error";
  readonly code?: string;
  readonly durationMs: number;
}

export interface OpLog {
  append(e: OpEntry): void;
  list(limit?: number): OpEntry[];
}

export function memoryOpLog(max = 5000): OpLog {
  const items: OpEntry[] = [];
  return {
    append(e) {
      items.push(e);
      if (items.length > max) items.splice(0, items.length - max);
    },
    list: (limit = 500) => items.slice(-limit).reverse(),
  };
}

/** JSON Lines log file (mode 0600); when the limit is exceeded, the file is rewritten with the latest entries. */
export function fileOpLog(file: string, max = 5000): OpLog {
  const read = (): OpEntry[] =>
    existsSync(file)
      ? readFileSync(file, "utf8")
          .split("\n")
          .filter(Boolean)
          .flatMap((l) => {
            try {
              return [JSON.parse(l) as OpEntry];
            } catch {
              return [];
            }
          })
      : [];
  let count = read().length;
  return {
    append(e) {
      appendFileSync(file, `${JSON.stringify(e)}\n`, { mode: 0o600 });
      count += 1;
      if (count > max * 1.2) {
        const keep = read().slice(-max);
        writeFileSync(file, keep.map((x) => JSON.stringify(x)).join("\n") + "\n", { mode: 0o600 });
        chmodSync(file, 0o600);
        count = keep.length;
      }
    },
    list: (limit = 500) => read().slice(-limit).reverse(),
  };
}
