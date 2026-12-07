import { randomUUID } from "node:crypto";
import { utilityProcess, type UtilityProcess } from "electron";
import type { ExecutorRequest, ExecutorResponse } from "../shared/executor-protocol.js";

/** Хозяин служебного процесса исполнителя в main: запуск, запросы с ответом, перезапуск после сбоя. */
export class ExecutorHost {
  private child: UtilityProcess | undefined;
  private readonly pending = new Map<string, (r: ExecutorResponse) => void>();

  constructor(private readonly entry: string) {}

  get pid(): number | undefined {
    return this.child?.pid;
  }

  start(): void {
    // Без сети и без переменных окружения main (токен туда не попадает ни в каком виде).
    // Предел памяти кучи: тяжёлый или вредоносный документ роняет только исполнитель, main его перезапускает.
    const child = utilityProcess.fork(this.entry, [], { serviceName: "megabrain-executor", env: {}, stdio: "inherit", execArgv: ["--max-old-space-size=1024"] });
    child.on("message", (m: ExecutorResponse) => {
      const done = this.pending.get(m.id);
      if (done) {
        this.pending.delete(m.id);
        done(m);
      }
    });
    child.on("exit", () => {
      // Сбой парсера не роняет main: все ожидающие получают ошибку, процесс запускается заново.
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
