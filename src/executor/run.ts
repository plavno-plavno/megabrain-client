import { homedir } from "node:os";
import { ZodError } from "zod";
import type { LocalToolName } from "@megabrain/contracts";
import type { ExecutorResponse, RunRequest } from "../shared/executor-protocol.js";
import { ToolError, TOOLS } from "./tools.js";

const running = new Map<string, AbortController>();

/** Execute a single request with timeout and abort support (task 8.3). */
export async function runTool(m: RunRequest): Promise<ExecutorResponse> {
  const started = Date.now();
  const ac = new AbortController();
  running.set(m.id, ac);
  const fn = TOOLS[m.tool as LocalToolName];
  let timer: NodeJS.Timeout | undefined;
  try {
    if (!fn) throw new ToolError("unsupported", "tool is not supported");
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new ToolError("timeout", "operation timed out"));
      }, m.timeoutMs);
    });
    const aborted = new Promise<never>((_, reject) => ac.signal.addEventListener("abort", () => reject(new ToolError("timeout", "operation aborted")), { once: true }));
    const result = await Promise.race([
      fn(m.args, {
        roots: m.roots,
        deny: { platform: process.platform, home: homedir() },
        signal: ac.signal,
        ...(m.uploadFileTypes ? { uploadFileTypes: m.uploadFileTypes } : {}),
      }),
      timeout,
      aborted,
    ]);
    return { kind: "result", id: m.id, ok: true, result, durationMs: Date.now() - started };
  } catch (e) {
    const error =
      e instanceof ToolError
        ? { code: e.code, message: e.message }
        : e instanceof ZodError
          ? { code: "invalid_args", message: "arguments do not match the tool description" }
          : { code: "failed", message: "operation failed" };
    return { kind: "result", id: m.id, ok: false, error, durationMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
    running.delete(m.id);
  }
}

export function abortTool(id: string): void {
  running.get(id)?.abort();
}
