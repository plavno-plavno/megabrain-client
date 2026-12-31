import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { StreamSnapshot } from "@megabrain/contracts";
import type { SecretStore } from "./session/secret-store.js";

type Account = { tenant: string; userId: string };
export type HistoryPage = { tag: string; messages: StreamSnapshot["messages"] };
export interface ThreadCache {
  read(space: string, thread: string): HistoryPage | undefined;
  save(space: string, thread: string, page: HistoryPage): void;
  drop(space: string, thread?: string): void;
  clear(): void;
}
const MAX_BYTES = 512 * 1024;
const TTL_MS = 24 * 60 * 60 * 1000;
const KEY_NAME = "space-history-key-v1";

// The database stores only the last server-provided page. SQL keys are opaque and
// ciphertext is bound to the profile account, server, space, thread and expiry.
export async function openThreadCache(file: string, server: string, secrets: SecretStore) {
  if (!secrets.persistent) return;
  let db: DatabaseSync | undefined;
  try {
    let encoded = await secrets.get(KEY_NAME);
    if (!encoded) {
      encoded = randomBytes(32).toString("base64");
      await secrets.set(KEY_NAME, encoded);
    }
    const key = Buffer.from(encoded, "base64");
    if (key.length !== 32) return;
    const sqlite = process.getBuiltinModule("node:sqlite");
    if (!sqlite) return;
    const store = (db = new sqlite.DatabaseSync(file));
    store.exec(`PRAGMA busy_timeout=0;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS pages (
        owner TEXT NOT NULL, space TEXT NOT NULL, thread TEXT NOT NULL, expires INTEGER NOT NULL,
        payload BLOB NOT NULL, PRIMARY KEY(owner,space,thread)
      );`);
    const purge = store.prepare("DELETE FROM pages WHERE expires<=?");
    purge.run(Date.now());
    const lookup = store.prepare("SELECT expires,payload FROM pages WHERE owner=? AND space=? AND thread=? AND expires>? AND length(payload)<=?");
    const put = store.prepare("INSERT OR REPLACE INTO pages VALUES (?,?,?,?,?)");
    const trim = store.prepare("DELETE FROM pages WHERE rowid IN (SELECT rowid FROM pages ORDER BY expires DESC,rowid DESC LIMIT -1 OFFSET 12)");
    const id = (...parts: string[]) => createHmac("sha256", key).update(JSON.stringify(parts)).digest("hex");
    return {
      close() {
        try {
          store.close();
        } finally {
          key.fill(0);
        }
      },
      forAccount(account: Account): ThreadCache {
        const owner = id(server, account.tenant, account.userId);
        const spaceId = (space: string) => id(owner, space);
        const keys = (space: string, thread: string) => [owner, spaceId(space), id(owner, space, thread)] as const;
        return {
          read(space, thread) {
            try {
              const scope = keys(space, thread);
              const row = lookup.get(...scope, Date.now(), MAX_BYTES + 28);
              if (!row || !(row.payload instanceof Uint8Array)) return;
              const data = Buffer.from(row.payload);
              const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
              cipher.setAAD(Buffer.from(JSON.stringify([...scope, row.expires])));
              cipher.setAuthTag(data.subarray(12, 28));
              const page = JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString()) as HistoryPage;
              if (/^[a-f0-9]{64}$/.test(page.tag) && Array.isArray(page.messages) && page.messages.length > 0 && page.messages.length <= 50) return page;
            } catch {
              /* Damaged or unavailable cache always falls back to a full network page. */
            }
          },
          save(space, thread, page) {
            try {
              if (!page.messages.length || page.messages.length > 50) return;
              const data = Buffer.from(JSON.stringify(page));
              if (data.length > MAX_BYTES) return;
              const scope = keys(space, thread);
              const expires = Date.now() + TTL_MS;
              const iv = randomBytes(12);
              const cipher = createCipheriv("aes-256-gcm", key, iv);
              cipher.setAAD(Buffer.from(JSON.stringify([...scope, expires])));
              const body = Buffer.concat([cipher.update(data), cipher.final()]);
              put.run(...scope, expires, Buffer.concat([iv, cipher.getAuthTag(), body]));
              trim.run();
            } catch {
              /* Best effort. Never interrupt message processing. */
            }
          },
          drop(space, thread) {
            try {
              if (thread) store.prepare("DELETE FROM pages WHERE owner=? AND space=? AND thread=?").run(...keys(space, thread));
              else store.prepare("DELETE FROM pages WHERE owner=? AND space=?").run(owner, spaceId(space));
            } catch {
              /* The server must still authorize every read. */
            }
          },
          clear() {
            try {
              store.prepare("DELETE FROM pages WHERE owner=?").run(owner);
            } catch {
              /* cache unavailable */
            }
          },
        };
      },
    };
  } catch {
    try {
      db?.close();
    } catch {
      /* unavailable */
    }
    return;
  }
}
