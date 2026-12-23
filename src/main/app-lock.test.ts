import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppLock } from "./app-lock";

const account = { tenant: "a", userId: "42" };
const config = { next: "only-a-test", minutes: 1 };
const make = () => new AppLock(dir, vi.fn());
let dir: string;

describe("app lock", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("expires on inactivity, stays locked through refresh and isolates accounts", async () => {
    dir = mkdtempSync(join(tmpdir(), "m-lock-"));
    let clock = 1;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const lock = make();
    lock.account(account, false);
    expect(await lock.verify("", config)).toBe(true);
    clock += 53000;
    lock.activity();
    clock += 50000;
    lock.check();
    expect(lock.locked).toBe(false);
    clock += 11000;
    lock.activity();
    lock.account(account, false);
    expect(lock.locked).toBe(true);
    expect(await lock.verify("", config)).toBe(false);
    expect(await lock.verify("bad")).toBe(false);
    expect(lock.locked).toBe(true);
    expect(await lock.verify(config.next)).toBe(true);
    const restart = make();
    restart.account(account, true);
    expect(restart.locked).toBe(true);
    restart.account({ ...account, tenant: "b" }, true);
    expect(restart.view().configured).toBe(false);
  });

  it("persists throttling and requires the current password to disable the lock", async () => {
    dir = mkdtempSync(join(tmpdir(), "m-lock-"));
    const lock = make();
    lock.account(account, false);
    await lock.verify("", config);
    lock.lock();
    for (let n = 0; n < 5; n++) expect(await lock.verify("bad")).toBe(false);
    const next = make();
    next.account(account, true);
    expect(next.view().retryAt).toBeGreaterThan(Date.now());
    expect(await next.verify(config.next)).toBe(false);
    vi.spyOn(Date, "now").mockReturnValue(next.view().retryAt + 1);
    expect(await next.verify(config.next)).toBe(true);
    expect(await next.verify("wrong", { minutes: 0, next: "" })).toBe(false);
    expect(await next.verify(config.next, { minutes: 0, next: "" })).toBe(true);
    expect(next.view().configured).toBe(false);
  }, 15000);
});
