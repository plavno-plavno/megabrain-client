"use client";

import { useMemo, useSyncExternalStore } from "react";
import type { SessionView } from "../../src/shared/ui";
import { advanceTour, initialTour, restoreTour, saveTour, tourView, type TourAction } from "./first-tour";

function accountKey(session: SessionView | undefined) {
  if (session?.state !== "signed_in" || !session.tenant || !session.userId) return null;
  return "meridian.tour.orbit.v1." + JSON.stringify([session.tenant, session.userId]);
}

function createTour(key: string | null) {
  let state = initialTour;
  const listeners = new Set<() => void>();
  if (key) {
    try {
      state = restoreTour(localStorage.getItem(key));
    } catch {
      // This window can still run the lesson when storage is unavailable.
    }
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => state,
    send(action: TourAction) {
      if (!key) return;
      const next = advanceTour(state, action);
      if (next === state) return;
      if (next.path !== state.path || next.phase !== state.phase) {
        try {
          localStorage.setItem(key, saveTour(next));
        } catch {
          // Keep current progress in memory.
        }
      }
      state = next;
      listeners.forEach((listener) => listener());
    },
  };
}

/** Mount once in the unlocked workspace. Switching identities replaces the store synchronously. */
export function useFirstTour(session: SessionView | undefined) {
  const key = accountKey(session);
  const store = useMemo(() => createTour(key), [key]);
  const state = useSyncExternalStore(store.subscribe, store.snapshot, () => initialTour);
  return { available: key !== null, ...state, ...tourView(state), send: store.send };
}

export type FirstTour = ReturnType<typeof useFirstTour>;
