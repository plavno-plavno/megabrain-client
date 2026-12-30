/**
 * Only the simulated workspace advances this route. Each scene lists the actions
 * it accepts and the resulting scene. Never listen to events from live chats.
 */
const route = {
  prompt:       [1, { choosePrompt: "composer" }],
  composer:     [1, { sendExample: "space" }],
  space:        [2, { openSpace: "threads" }],
  threads:      [2, { openThread: "messages" }],
  messages:     [2, { findReschedule: "files" }],
  files:        [3, { openFiles: "plan" }],
  plan:         [3, { openPlan: "readPlan" }],
  readPlan:     [3, { chooseGuests: "guests" }],
  guests:       [3, { closePlan: "contexts" }],
  contexts:     [4, { openContexts: "newContext" }],
  newContext:   [4, { newContext: "nameContext" }],
  nameContext:  [4, { createContext: "sources" }],
  sources:      [4, { addFile: "fileOnly", addThread: "threadOnly" }],
  fileOnly:     [4, { addThread: "both" }],
  threadOnly:   [4, { addFile: "both" }],
  both:         [4, { openDialog: "dialog" }],
  dialog:       [4, { openPicker: "picker" }],
  picker:       [4, { selectContext: "selected" }],
  selected:     [4, { attachContext: "attached" }],
  attached:     [4, { requestDraft: "date" }],
  date:         [5, { chooseFriday: "draft" }],
  draft:        [5, { openDraft: "review" }],
  review:       [5, { finish: "reward" }],
  reward:       [5, {}],
} as const;

export type TourScene = keyof typeof route;
export type TourTarget = { [S in TourScene]: keyof (typeof route)[S][1] }[TourScene];
export type TourAction = TourTarget | "start" | "later" | "skip" | "pause" | "resume" | "back" | "hint" | "tryAgain";
export type TourPhase = "new" | "later" | "skipped" | "active" | "paused" | "completed";

export interface TourState {
  readonly phase: TourPhase;
  readonly path: readonly TourScene[];
  readonly feedback: "hint" | "retry" | null;
}

export const initialTour: TourState = { phase: "new", path: ["prompt"], feedback: null };

function targets(scene: TourScene): Partial<Record<TourTarget, TourScene>> {
  return route[scene][1];
}

export function tourView(state: TourState) {
  const scene = state.path.at(-1)!;
  return {
    scene,
    chapter: route[scene][0],
    isTarget: (target: TourTarget) => state.phase === "active" && Object.hasOwn(targets(scene), target),
    hasTime: state.path.includes("files"),
    hasGuests: state.path.includes("guests"),
    hasFile: state.path.includes("fileOnly") || state.path.includes("both"),
    hasThread: state.path.includes("threadOnly") || state.path.includes("both"),
    attached: state.path.includes("attached"),
  };
}

export function advanceTour(state: TourState, action: TourAction): TourState {
  const { phase, path } = state;
  if (phase !== "active") {
    if (action === "start") return { ...initialTour, phase: "active" };
    if (action === "resume" && phase === "paused") return { ...state, phase: "active" };
    if ((phase === "new" || phase === "later") && (action === "later" || action === "skip")) {
      return { ...initialTour, phase: action === "skip" ? "skipped" : "later" };
    }
    return state;
  }

  switch (action) {
    case "start": case "resume": case "later": return state;
    case "skip": return { ...initialTour, phase: "skipped" };
    case "pause": return { ...state, phase: "paused", feedback: null };
    case "hint": return { ...state, feedback: state.feedback === "hint" ? null : "hint" };
    case "tryAgain": return { ...state, feedback: "retry" };
    case "back":
      return path.length > 1 ? { ...state, path: path.slice(0, -1), feedback: null } : initialTour;
    default: {
      const next = targets(path.at(-1)!)[action];
      if (!next) return state;
      return { path: [...path, next], phase: next === "reward" ? "completed" : "active", feedback: null };
    }
  }
}

// Save only scene IDs and lifecycle state. Resume explicitly after a restart so
// an interrupted lesson cannot take over a deep link or a newly opened chat.
export function saveTour(state: TourState): string {
  return JSON.stringify({ phase: state.phase === "active" ? "paused" : state.phase, path: state.path });
}

export function restoreTour(raw: string | null): TourState {
  if (!raw) return initialTour;
  try {
    const { phase, path } = JSON.parse(raw);
    if (phase === "skipped" || phase === "later") return { ...initialTour, phase };
    if (phase !== "paused" && phase !== "completed") return initialTour;
    if (!Array.isArray(path) || path.length > Object.keys(route).length || path[0] !== "prompt") return initialTour;
    // Checking the entire path also protects Back against fabricated checkpoints.
    for (let i = 1; i < path.length; i++) {
      if (!Object.values(targets(path[i - 1])).includes(path[i])) return initialTour;
    }
    if ((phase === "completed") !== (path.at(-1) === "reward")) return initialTour;
    return { phase, path, feedback: null };
  } catch {
    return initialTour;
  }
}
