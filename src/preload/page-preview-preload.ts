import { ipcRenderer } from "electron";

// Minimal isolated preload for HTML page previews (`design.md`, decision 2).
// Deliberately does NOT call `contextBridge` and exposes zero globals or IPC methods to untrusted HTML.
// Emits `pagePreview.unconsumedEscape` only for trusted Escape keydowns that the page did not consume.
window.addEventListener(
  "keydown",
  (e: KeyboardEvent) => {
    if (!e.isTrusted) return;
    if (e.key !== "Escape") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // Defer to a macrotask so ALL synchronous bubble-phase listeners (including page `window`
    // listeners registered after preload) finish before we inspect `e.defaultPrevented`.
    // Note: microtasks in Blink run between individual `window` listeners, so `setTimeout(..., 0)` is required.
    setTimeout(() => {
      if (!e.defaultPrevented) {
        ipcRenderer.send("pagePreview.unconsumedEscape");
      }
    }, 0);
  },
  false,
);
