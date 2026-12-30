import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchReleases } from "./release-monitor.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("uses a signal immediately and serializes a burst during a download", async () => {
  let finish!: (version: string) => void;
  const wait = vi.fn().mockResolvedValueOnce("a").mockResolvedValue("b");
  const check = vi
    .fn()
    .mockImplementationOnce((announce) => {
      announce("1.2.0");
      return new Promise((resolve) => {
        finish = resolve;
      });
    })
    .mockResolvedValue("1.2.0");
  const staged = vi.fn().mockReturnValue(true);
  const notify = vi.fn();
  const monitor = watchReleases({ check, staged }, notify, wait);
  await vi.advanceTimersByTimeAsync(600);
  expect(wait).toHaveBeenCalledWith("a", expect.any(AbortSignal));
  expect(check).toHaveBeenCalledTimes(1);
  expect(monitor.current()).toEqual({ phase: "downloading", version: "1.2.0" });
  expect(monitor.canRestart("1.2.0")).toBe(false);
  finish("1.2.0");
  await vi.advanceTimersByTimeAsync(1);
  expect(check).toHaveBeenCalledTimes(2);
  expect(notify).toHaveBeenCalledTimes(2);
  expect(monitor.canRestart("1.2.0")).toBe(true);
  expect(monitor.canRestart("1.2.1")).toBe(false);
  staged.mockReturnValue(false);
  expect(monitor.canRestart("1.2.0")).toBe(false);
  expect(monitor.current()?.phase).toBe("retry");
  monitor.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("polls a static host if the watch endpoint is absent and retries a failed payload", async () => {
  const check = vi
    .fn()
    .mockImplementationOnce((announce) => {
      announce("1.2.1");
      throw Error("truncated");
    })
    .mockResolvedValue("1.2.1");
  const notify = vi.fn();
  const monitor = watchReleases({ check, staged: () => true }, notify, vi.fn().mockRejectedValue(Error("unavailable")));
  await vi.advanceTimersByTimeAsync(1);
  expect(monitor.current()?.phase).toBe("retry");
  await vi.advanceTimersByTimeAsync(30000);
  expect(monitor.current()?.phase).toBe("ready");
  expect(check).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(30000);
  expect(notify).toHaveBeenCalledTimes(3);
  monitor.stop();
  await vi.advanceTimersByTimeAsync(100000);
  expect(check).toHaveBeenCalledTimes(3);
});
