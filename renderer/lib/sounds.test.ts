import { afterEach, expect, it, vi } from "vitest";
import { createSoundPlayer, setSoundEnabled } from "./sounds";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it("groups bursts, remembers suppressed events, and avoids overlapping clips", () => {
  const play = vi.fn();
  const sound = createSoundPlayer("burst", play);
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  sound("message", "a");
  clock.mockReturnValue(500);
  sound("notice", "b");
  clock.mockReturnValue(800);
  sound("notice", "c");
  clock.mockReturnValue(2500);
  sound("message", "d");
  clock.mockReturnValue(4000);
  sound("message", "a");
  sound("message", "d");
  sound("message", "e");
  expect(play.mock.calls).toEqual([["message"], ["notice"], ["message"]]);
});

it("keeps independent per-account settings and does not play muted history when re-enabled", () => {
  const play = vi.fn();
  const sound = createSoundPlayer("alice", play);
  setSoundEnabled("alice", "message", false);
  sound("message", "a");
  sound("notice", "b");
  setSoundEnabled("alice", "message", true);
  sound("message", "a");
  createSoundPlayer("bob", play)("message", "a");
  expect(play.mock.calls).toEqual([["notice"], ["message"]]);
});
