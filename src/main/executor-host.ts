import { randomUUID } from "node:crypto";
import { utilityProcess, type UtilityProcess } from "electron";
import type { ExecutorRequest, ExecutorResponse } from "../shared/executor-protocol.js";

/** Host for the executor worker process in main: spawn, request-response, restart on crash. */
export class ExecutorHost {
  private child: UtilityProcess | undefined;
  private readonly pending = new Map<string, (r: ExecutorResponse) => void>();

  constructor(private readonly entry: string) {}

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(): void {
    // No network access and no main environment variables (tokens never leak there in any form).
    // Heap memory limit: a heavy or malicious document only crashes the executor; main restarts it.
    const child = utilityProcess.fork(this.entry, [], { serviceName: "megabrain-executor", env: {}, stdio: "inherit", execArgv: ["--max-old-space-size=1024"] });
    child.on("message", (m: ExecutorResponse) => {
      const done = this.pending.get(m.id);
      if (done) {
        this.pending.delete(m.id);
        done(m);
      }
    });
    child.on("exit", () => {
      // Parser crash does not take down main: all pending callers receive an error and the process respawns.
      for (const [id, done] of this.pending) done({ kind: "result", id, ok: false, error: { code: "failed", message: "executor crashed" } });
      this.pending.clear();
      if (this.child === child) {
        this.child = undefined;
        if (!this.stopped) this.start();
      }
    });
    this.child = child;
  }

  private stopped = false;

  request(m: Omit<ExecutorRequest, "id"> & { id?: string }): Promise<ExecutorResponse> {
    if (!this.child) this.start();
    const id = m.id ?? randomUUID();
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child?.postMessage({ ...m, id });
    });
  }

  abort(id: string): void {
    this.child?.postMessage({ kind: "abort", id } satisfies ExecutorRequest);
  }

  stop(): void {
    this.stopped = true;
    this.child?.kill();
    this.child = undefined;
  }
}
