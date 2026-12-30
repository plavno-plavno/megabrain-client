import { describe, expect, it } from "vitest";
import { advanceTour, initialTour, restoreTour, saveTour, tourView, type TourAction, type TourState } from "./first-tour";

const start = ["start", "choosePrompt", "sendExample", "openSpace", "openThread"] as const;
const sources = [...start, "findReschedule", "openFiles", "openPlan", "chooseGuests",
  "closePlan", "openContexts", "newContext", "createContext"] as const;
const end = ["openDialog", "openPicker", "selectContext", "attachContext", "requestDraft", "chooseFriday", "openDraft", "finish"] as const;

function run(...actions: TourAction[]) {
  return actions.reduce(advanceTour, initialTour);
}

describe("first tour", () => {
  it.each([
    ["addThread", "addFile"],
    ["addFile", "addThread"],
  ] as const)("supports %s before %s with Back and checkpoint restore", (first, second) => {
    const single = run(...sources, first);
    expect(tourView(single).isTarget(second)).toBe(true);
    expect(advanceTour(single, first)).toBe(single);
    expect(advanceTour(single, "openDialog")).toBe(single);
    const both = advanceTour(single, second);
    expect(tourView(both)).toMatchObject({ chapter: 4, hasFile: true, hasThread: true, hasTime: true, hasGuests: true });
    const restored = advanceTour(restoreTour(saveTour(both)), "resume");
    expect(advanceTour(restored, "back")).toEqual(single);
    const complete = end.reduce<TourState>(advanceTour, restored);
    expect(complete.phase).toBe("completed");
    expect(tourView(complete)).toMatchObject({ chapter: 5, scene: "reward", attached: true });
    expect(restoreTour(saveTour(complete))).toEqual(complete);
    expect(advanceTour(complete, "start")).toEqual(run("start"));
  });

  it("requires both checks, an attached context and a reviewed draft", () => {
    const actions = [...sources, "addThread", "addFile", ...end] as const;
    let state = initialTour;
    for (const action of actions) {
      if (action !== "finish") expect(advanceTour(state, "finish")).toBe(state);
      const before = state;
      state = advanceTour(state, action);
      expect(state).not.toBe(before);
      if (state.phase === "active") {
        expect(advanceTour(state, "back")).toEqual(before);
        expect(advanceTour(restoreTour(saveTour(state)), "resume")).toEqual(state);
      }
    }
  });

  it("keeps the current scene after a wrong answer and clears feedback on success", () => {
    const state = run(...start);
    const wrong = advanceTour(state, "tryAgain");
    expect(wrong.feedback).toBe("retry");
    expect(tourView(wrong).hasTime).toBe(false);
    expect(advanceTour(wrong, "findReschedule")).toEqual(run(...start, "findReschedule"));
    expect(run(...start, "hint", "hint")).toEqual(state);
    expect(run(...start, "pause", "findReschedule", "resume")).toEqual(state);
  });

  it("distinguishes later and skip from pausing an active lesson", () => {
    for (const action of ["later", "skip"] as const) {
      const saved = restoreTour(saveTour(run(action)));
      expect(saved.phase).toBe(action === "later" ? "later" : "skipped");
      expect(advanceTour(saved, "start")).toEqual(run("start"));
    }
    expect(run(...start, "skip")).toEqual(run("skip"));
    expect(saveTour(run(...start, "hint"))).toEqual(saveTour(run(...start, "pause")));
  });

  it.each([
    null, "invalid", "null", '{"phase":"paused","path":["prompt","reward"]}',
    '{"phase":"paused","path":["prompt","composer","missing"]}',
    '{"phase":"completed","path":["prompt"]}', '{"phase":"paused","path":["__proto__"]}',
  ])("ignores an invalid checkpoint %s", (raw) => {
    expect(restoreTour(raw)).toEqual(initialTour);
  });
});
