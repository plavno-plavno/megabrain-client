import type { ClientUpdate } from "../shared/ui.js";
import { waitForRelease, type releaseDownloader } from "./updates.js";

export function watchReleases(downloader: ReturnType<typeof releaseDownloader>, notify: (status: ClientUpdate) => void, wait = waitForRelease) {
  const controller = new AbortController();
  const { signal } = controller;
  let status: ClientUpdate | undefined;
  let checking = false;
  let started = false;
  let failed = false;
  let queued = false;
  let poll: NodeJS.Timeout;
  let reconnect: NodeJS.Timeout;
  let revision = "";
  let connected = false;

  function publish(version: string, phase: ClientUpdate["phase"]) {
    if (signal.aborted || (status?.version === version && status.phase === phase)) return;
    status = { version, phase };
    notify(status);
  }

  function schedule() {
    clearTimeout(poll);
    if (!signal.aborted) poll = setTimeout(check, connected && !failed && status?.phase !== "retry" ? 300_000 : 30_000);
  }

  async function check() {
    if (signal.aborted) return;
    if (checking) {
      queued = true;
      return;
    }
    started = true;
    checking = true;
    clearTimeout(poll);
    try {
      const ready = await downloader.check((version) => publish(version, "downloading"));
      failed = false;
      if (ready) publish(ready, "ready");
    } catch {
      failed = true;
      if (status?.phase === "downloading") publish(status.version, "retry");
    } finally {
      checking = false;
      if (queued) {
        queued = false;
        void check();
      } else schedule();
    }
  }

  async function listen() {
    try {
      const next = await wait(revision, signal);
      if (signal.aborted) return;
      connected = true;
      if (next !== revision) {
        revision = next;
        void check();
      }
    } catch {
      if (signal.aborted) return;
      const dropped = connected;
      connected = false;
      if (dropped) schedule();
      if (!started) void check();
    }
    reconnect = setTimeout(listen, connected ? 250 : 30_000);
  }
  // Subscribe before the initial read so an atomic publish cannot slip between them.
  poll = setTimeout(check, 1500);
  void listen();
  return {
    current: () => status,
    canRestart(version: string) {
      if (status?.phase !== "ready" || version !== status.version) return false;
      try {
        if (downloader.staged(version)) return true;
      } catch {
        /* Staging directory no longer accessible. */
      }
      publish(version, "retry");
      void check();
      return false;
    },
    check,
    stop() {
      controller.abort();
      clearTimeout(poll);
      clearTimeout(reconnect);
    },
  };
}
