import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareLinuxRestart, restartArgs } from "./restart.js";

it("keeps display settings without replaying login URLs or debugging switches", () => {
  expect(restartArgs(["--lang=ru", "--ozone-platform=wayland", "--inspect=0", "megabrain://auth/callback?code=one-time", "--disable-gpu"])).toEqual([
    "--lang=ru",
    "--ozone-platform=wayland",
    "--disable-gpu",
  ]);
});

describe.skipIf(process.platform !== "linux")("Linux update restart", () => {
  let dir: string;
  let target: string;
  let marker: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "meridian-restart-"));
    target = join(dir, "Meridian's app");
    marker = join(dir, "started");
    writeFileSync(target, '#!/bin/sh\nprintf "%s" "$2" > "$1"\n', { mode: 0o700 });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("waits until the old process releases the profile and then starts without a second manual launch", async () => {
    const old = spawn("/bin/sleep", ["10"]);
    try {
      const value = "literal $(echo test)";
      expect(await prepareLinuxRestart(target, [marker, value], () => true, false, old.pid)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(existsSync(marker)).toBe(false);
      const exited = once(old, "exit");
      old.kill();
      await exited;
      await vi.waitFor(() => expect(readFileSync(marker, "utf8")).toBe(value));
    } finally {
      if (!old.killed) old.kill();
    }
  });

  it("does not arm a cancelled or superseded release", async () => {
    expect(await prepareLinuxRestart(target, [marker], () => false, false)).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  it("reports missing executables before asking the app to quit", async () => {
    const confirm = vi.fn(() => true);
    await expect(prepareLinuxRestart(marker, [], confirm, false)).rejects.toThrow("Restart helper unavailable");
    expect(confirm).not.toHaveBeenCalled();
  });
});
