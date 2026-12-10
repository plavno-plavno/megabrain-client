import { describe, expect, it, vi } from "vitest";
import { pickFilesWithFallback } from "./file-picker.js";

describe("pickFilesWithFallback", () => {
  it("uses zenity on linux and parses single and multiple paths with spaces without calling electronPick", async () => {
    const electronPick = vi.fn(async () => ["/fallback/file.txt"]);
    const runZenity = vi.fn(async (args: string[]) => {
      expect(args).toEqual(["--file-selection", "--multiple", "--separator=\n", "--title=Приложить файлы"]);
      return "/tmp/ spaced file.md \n/tmp/dir with spaces/report.pdf\n";
    });
    const logs: string[] = [];

    const result = await pickFilesWithFallback({
      title: "Приложить файлы",
      platform: "linux",
      e2e: false,
      electronPick,
      runZenity,
      log: (m) => logs.push(m),
    });

    expect(result).toEqual(["/tmp/ spaced file.md ", "/tmp/dir with spaces/report.pdf"]);
    expect(runZenity).toHaveBeenCalledTimes(1);
    expect(electronPick).not.toHaveBeenCalled();
    expect(logs).toEqual(["[attach] pickFiles backend=zenity count=2"]);
  });

  it("returns [] on zenity cancel (exit code 1 or 5) without falling back to electronPick", async () => {
    for (const code of [1, 5]) {
      const electronPick = vi.fn(async () => ["/fallback/file.txt"]);
      const runZenity = vi.fn(async () => {
        throw Object.assign(new Error("cancelled"), { code, stderr: "" });
      });

      const result = await pickFilesWithFallback({
        title: "Приложить файлы",
        platform: "linux",
        e2e: false,
        electronPick,
        runZenity,
      });

      expect(result).toEqual([]);
      expect(electronPick).not.toHaveBeenCalled();
    }
  });

  it("falls back to electronPick when zenity is missing (ENOENT) or fails to open display", async () => {
    for (const err of [
      Object.assign(new Error("spawn zenity ENOENT"), { code: "ENOENT" }),
      Object.assign(new Error("display failed"), { code: 1, stderr: "Gtk-WARNING **: cannot open display" }),
    ]) {
      const electronPick = vi.fn(async () => ["/electron/picked.png"]);
      const runZenity = vi.fn(async () => {
        throw err;
      });
      const logs: string[] = [];

      const result = await pickFilesWithFallback({
        title: "Приложить файлы",
        platform: "linux",
        e2e: false,
        electronPick,
        runZenity,
        log: (m) => logs.push(m),
      });

      expect(result).toEqual(["/electron/picked.png"]);
      expect(electronPick).toHaveBeenCalledTimes(1);
      expect(logs[0]).toContain("fallback=electron");
      expect(logs[1]).toBe("[attach] pickFiles backend=electron count=1");
    }
  });

  it("skips zenity and uses electronPick when e2e is true even on linux", async () => {
    const electronPick = vi.fn(async () => ["/e2e/file.md"]);
    const runZenity = vi.fn(async () => "/should/not/run.md\n");

    const result = await pickFilesWithFallback({
      title: "Приложить файлы",
      platform: "linux",
      e2e: true,
      electronPick,
      runZenity,
    });

    expect(result).toEqual(["/e2e/file.md"]);
    expect(runZenity).not.toHaveBeenCalled();
    expect(electronPick).toHaveBeenCalledTimes(1);
  });

  it("skips zenity on non-linux platforms", async () => {
    for (const platform of ["darwin", "win32"] as const) {
      const electronPick = vi.fn(async () => [`/${platform}/file.txt`]);
      const runZenity = vi.fn(async () => "/should/not/run.md\n");

      const result = await pickFilesWithFallback({
        title: "Приложить файлы",
        platform,
        e2e: false,
        electronPick,
        runZenity,
      });

      expect(result).toEqual([`/${platform}/file.txt`]);
      expect(runZenity).not.toHaveBeenCalled();
      expect(electronPick).toHaveBeenCalledTimes(1);
    }
  });
});
