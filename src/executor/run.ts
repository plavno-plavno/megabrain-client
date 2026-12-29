import { homedir } from "node:os";
import { ZodError } from "zod";
import type { LocalToolName } from "@megabrain/contracts";
import { DOCX_MAX_BYTES, type DocBlueprint } from "../shared/docx.js";
import { compileDocx, DocxKitError, parseDocx } from "../shared/docx-kit/index.js";
import type { ExecutorResponse, InternalExecutorTool, RunRequest } from "../shared/executor-protocol.js";
import { parseTabularPreviewInMain } from "../main/tabular-preview.js";
import { extractPdfPages } from "./extract.js";
import { extractDocumentText, ToolError, TOOLS } from "./tools.js";

const MAX_INTERNAL_PDF_BYTES = 10 * 1024 * 1024;
const MAX_INTERNAL_TABULAR_BYTES = 10 * 1024 * 1024;
const running = new Map<string, AbortController>();

const INTERNAL_TOOLS = new Set<InternalExecutorTool>([
  "internal.extractPdfPages",
  "internal.extractDocumentText",
  "internal.parseDocx",
  "internal.compileDocx",
  "internal.parseTabular",
]);

function extractBinaryPayload(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  return null;
}

class InternalExecutorError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "InternalExecutorError";
  }
}

function mapDocxToolError(e: unknown): ToolError | InternalExecutorError {
  if (e instanceof ToolError || e instanceof InternalExecutorError) return e;
  if (e instanceof DocxKitError) {
    if (e.code === "DOC_TOO_LARGE") return new ToolError("too_large", e.message);
    if (e.code === "INVALID_BLUEPRINT") return new ToolError("invalid_args", e.message);
    return new InternalExecutorError("invalid_docx", e.message);
  }
  return new InternalExecutorError("invalid_docx", e instanceof Error ? e.message : "invalid docx");
}

async function runInternalPdfPages(args: unknown, signal: AbortSignal) {
  const rec = args as { bytes?: unknown; base64?: unknown } | null;
  let buf: Uint8Array | null = rec ? extractBinaryPayload(rec.bytes) : null;
  if (!buf && rec && typeof rec.base64 === "string" && rec.base64.length > 0) {
    buf = Buffer.from(rec.base64, "base64");
  }
  if (!buf || buf.byteLength === 0) {
    throw new ToolError("invalid_args", "PDF byte payload is required");
  }
  if (buf.byteLength > MAX_INTERNAL_PDF_BYTES) {
    throw new ToolError("too_large", "PDF exceeds 10 MiB preview limit");
  }
  if (signal.aborted) throw new ToolError("timeout", "operation aborted");
  return extractPdfPages(buf);
}

async function runInternalParseDocx(args: unknown, signal: AbortSignal) {
  const rec = args as { bytes?: unknown } | null;
  const bytes = rec ? extractBinaryPayload(rec.bytes) : null;
  if (!bytes || bytes.byteLength === 0) {
    throw new ToolError("invalid_args", "DOCX byte payload is required");
  }
  if (bytes.byteLength > DOCX_MAX_BYTES) {
    throw new ToolError("too_large", "DOCX exceeds 10 MiB limit");
  }
  if (signal.aborted) throw new ToolError("timeout", "operation aborted");
  try {
    return await parseDocx(bytes);
  } catch (e) {
    throw mapDocxToolError(e);
  }
}

async function runInternalCompileDocx(args: unknown, signal: AbortSignal) {
  const rec = args as { blueprint?: unknown } | null;
  if (!rec || !rec.blueprint || typeof rec.blueprint !== "object") {
    throw new ToolError("invalid_args", "DOCX blueprint is required");
  }
  if (signal.aborted) throw new ToolError("timeout", "operation aborted");
  try {
    return await compileDocx(rec.blueprint as DocBlueprint);
  } catch (e) {
    throw mapDocxToolError(e);
  }
}

async function runInternalParseTabular(args: unknown, signal: AbortSignal) {
  const rec = args as { path?: unknown; bytes?: unknown; maxRowsPerSheet?: unknown } | null;
  const bytes = rec ? extractBinaryPayload(rec.bytes) : null;
  if (!rec || typeof rec.path !== "string" || rec.path.length === 0 || !bytes) {
    throw new ToolError("invalid_args", "tabular path and byte payload are required");
  }
  if (bytes.byteLength > MAX_INTERNAL_TABULAR_BYTES) {
    throw new ToolError("too_large", "tabular file exceeds 10 MiB preview limit");
  }
  if (signal.aborted) throw new ToolError("timeout", "operation aborted");
  const maxRows =
    typeof rec.maxRowsPerSheet === "number" && Number.isInteger(rec.maxRowsPerSheet) && rec.maxRowsPerSheet > 0
      ? rec.maxRowsPerSheet
      : undefined;
  try {
    return await parseTabularPreviewInMain(rec.path, bytes, maxRows);
  } catch (e) {
    if (e instanceof ToolError || e instanceof InternalExecutorError) throw e;
    throw new InternalExecutorError("invalid_tabular", "failed to parse tabular file");
  }
}

/** Execute a single request with timeout and abort support (task 8.3). */
export async function runTool(m: RunRequest): Promise<ExecutorResponse> {
  const started = Date.now();
  const ac = new AbortController();
  running.set(m.id, ac);
  const isInternal = INTERNAL_TOOLS.has(m.tool as InternalExecutorTool);
  const fn = isInternal ? null : TOOLS[m.tool as LocalToolName];
  let timer: NodeJS.Timeout | undefined;
  try {
    if (!isInternal && !fn) throw new ToolError("unsupported", "tool is not supported");
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ac.abort();
        reject(new ToolError("timeout", "operation timed out"));
      }, m.timeoutMs);
    });
    const aborted = new Promise<never>((_, reject) => ac.signal.addEventListener("abort", () => reject(new ToolError("timeout", "operation aborted")), { once: true }));
    const toolCtx = {
      roots: m.roots,
      deny: { platform: process.platform, home: homedir() },
      signal: ac.signal,
      ...(m.uploadFileTypes ? { uploadFileTypes: m.uploadFileTypes } : {}),
    };
    const work =
      m.tool === "internal.extractPdfPages"
        ? runInternalPdfPages(m.args, ac.signal)
        : m.tool === "internal.extractDocumentText"
          ? extractDocumentText(m.args, toolCtx)
          : m.tool === "internal.parseDocx"
            ? runInternalParseDocx(m.args, ac.signal)
            : m.tool === "internal.compileDocx"
              ? runInternalCompileDocx(m.args, ac.signal)
              : m.tool === "internal.parseTabular"
                ? runInternalParseTabular(m.args, ac.signal)
                : fn!(m.args, toolCtx);
    const result = await Promise.race([work, timeout, aborted]);
    return { kind: "result", id: m.id, ok: true, result, durationMs: Date.now() - started };
  } catch (e) {
    const error =
      e instanceof ToolError || e instanceof InternalExecutorError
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
