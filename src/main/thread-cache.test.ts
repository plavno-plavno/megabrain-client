import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { memorySecretStore } from "./session/secret-store.js";
import { openThreadCache } from "./thread-cache.js";

const account = { tenant: "tenant-private", userId: "user:private" };
const page = { tag: "a".repeat(64), messages: [{ id: "x", role: "user" as const, text: "private-message-abc" }] };
let path: string, dir: string;
let secrets: ReturnType<typeof memorySecretStore>;
let cache: Awaited<ReturnType<typeof openThreadCache>>;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "meridian-pages-"));
  path = join(dir, "cache.sqlite");
  secrets = { ...memorySecretStore(), persistent: true };
});
afterEach(() => {
  vi.restoreAllMocks();
  cache?.close();
  cache = undefined;
  rmSync(dir, { recursive: true, force: true });
});

it("does not open any database without the OS store", async () => {
  expect(await openThreadCache(path, "host", memorySecretStore())).toBeUndefined();
  expect(readdirSync(dir)).toEqual([]);
});

it("persists encrypted pages across restarts scoped to host, tenant, account, space and thread", async () => {
  cache = await openThreadCache(path, "host", secrets);
  const a = cache!.forAccount(account);
  a.save("space-private", "thread-private", page);
  expect(a.read("space-private", "thread-private")).toEqual(page);
  for (const file of readdirSync(dir)) {
    expect(readFileSync(join(dir, file)).toString("latin1")).not.toContain("private");
  }
  cache!.close();
  cache = await openThreadCache(path, "host", secrets);
  expect(cache!.forAccount(account).read("space-private", "thread-private")).toEqual(page);
  expect(cache!.forAccount({ ...account, userId: "other" }).read("space-private", "thread-private")).toBeUndefined();
  expect(cache!.forAccount({ ...account, tenant: "other" }).read("space-private", "thread-private")).toBeUndefined();
  expect(cache!.forAccount(account).read("other", "thread-private")).toBeUndefined();
  expect(cache!.forAccount(account).read("space-private", "other")).toBeUndefined();
  cache!.close();
  cache = await openThreadCache(path, "other-host", secrets);
  expect(cache!.forAccount(account).read("space-private", "thread-private")).toBeUndefined();
});

it("expires after one day, bounds growth and drops entries on revocation and sign out", async () => {
  cache = await openThreadCache(path, "host", secrets);
  const a = cache!.forAccount(account);
  for (let i = 0; i < 13; i++) a.save("s", String(i), page);
  expect(a.read("s", "0")).toBeUndefined();
  expect(a.read("s", "1")).toEqual(page);
  a.drop("s", "1");
  expect(a.read("s", "1")).toBeUndefined();
  expect(a.read("s", "2")).toEqual(page);
  a.drop("s");
  expect(a.read("s", "2")).toBeUndefined();
  a.save("s", "t", page);
  a.clear();
  expect(a.read("s", "t")).toBeUndefined();
  a.save("s", "t", page);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86_400_001);
  expect(a.read("s", "t")).toBeUndefined();
});

it("treats tampering or a changed key as a miss", async () => {
  cache = await openThreadCache(path, "host", secrets);
  const a = cache!.forAccount(account);
  a.save("s", "t", page);
  const db = new DatabaseSync(path);
  db.exec("UPDATE pages SET payload=zeroblob(length(payload))");
  db.close();
  expect(a.read("s", "t")).toBeUndefined();
  a.save("s", "t", page);
  cache!.close();
  cache = await openThreadCache(path, "host", { ...memorySecretStore(), persistent: true });
  expect(cache!.forAccount(account).read("s", "t")).toBeUndefined();
});
