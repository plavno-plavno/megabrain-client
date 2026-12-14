import { homedir } from "node:os";
import { ZodError } from "zod";
import type { LocalToolName } from "@megabrain/contracts";
import type { ExecutorResponse, RunRequest } from "../shared/executor-protocol.js";
import { extractPdfPages } from "./extract.js";
import { ToolError, TOOLS } from "./tools.js";

const MAX_INTERNAL_PDF_BYTES = 10 * 1024 * 1024;
const running = new Map<string, AbortController>();

async function runInternalPdfPages(args: unknown, signal: AbortSignal) {
  const rec = args as { base64?: unknown } | null;
  if (!rec || typeof rec.base64 !== "string" || rec.base64.length === 0) {
    throw new ToolError("invalid_args", "base64 PDF payload is required");
  }
  const buf = Buffer.from(rec.base64, "base64");
  if (buf.byteLength === 0 || buf.byteLength > MAX_INTERNAL_PDF_BYTES) {
    throw new ToolError("too_large", "PDF exceeds 10 MiB preview limit");
  }
  if (signal.aborted) throw new ToolError("timeout", "operation aborted");
  return extractPdfPages(buf);
}

/** Execute a single request with timeout and abort support (task 8.3). */
export async function runTool(m: RunRequest): Promise<ExecutorResponse> {
  const started = Date.now();
  const ac = new AbortController();
  running.set(m.id, ac);
  const fn = m.tool === "internal.extractPdfPages" ? null : TOOLS[m.tool as LocalToolName];
  let timer: NodeJS.Timeout | undefined;
  try {
    if (m.tool !== "internal.extractPdfPages" && !fn) throw new ToolError("unsupported", "tool is not supported");
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new ToolError("timeout", "operation timed out"));
      }, m.timeoutMs);
    });
    const aborted = new Promise<never>((_, reject) => ac.signal.addEventListener("abort", () => reject(new ToolError("timeout", "operation aborted")), { once: true }));
    const work =
      m.tool === "internal.extractPdfPages"
        ? runInternalPdfPages(m.args, ac.signal)
        : fn!(m.args, {
            roots: m.roots,
            deny: { platform: process.platform, home: homedir() },
            signal: ac.signal,
            ...(m.uploadFileTypes ? { uploadFileTypes: m.uploadFileTypes } : {}),
          });
    const result = await Promise.race([work, timeout, aborted]);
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
