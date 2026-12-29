"use client";

import { useLayoutEffect, useState } from "react";

/** Renderer preferences are local to this Electron profile. The approval window shares its origin. */
export function useAppearanceFlag(key: "megabrain.lightTheme" | "megabrain.compactSidebar" | "megabrain.jobsSchedule") {
  const [enabled, setEnabled] = useState(false);
  useLayoutEffect(() => {
    const read = () => {
      try {
        setEnabled(localStorage.getItem(key) === "1");
      } catch {
        // The controls still work for this window if storage is unavailable.
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) read();
    };
    read();
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [key]);

  const update = (next: boolean) => {
    setEnabled(next);
    try {
      localStorage.setItem(key, next ? "1" : "0");
    } catch {
      // Keep the in-memory choice.
    }
  };
  return [enabled, update] as const;
}

export function useLightTheme() {
  const [light, setLight] = useAppearanceFlag("megabrain.lightTheme");
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.classList.contains("dark") === !light) return;
    // Apply text and background colors together, even on long hover transitions.
    root.classList.add("theme-change");
    root.classList.toggle("dark", !light);
    void root.offsetWidth;
    root.classList.remove("theme-change");
  }, [light]);
  return [light, setLight] as const;
}
