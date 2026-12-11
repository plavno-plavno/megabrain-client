/**
 * `device.call` pipeline in main (tasks 8.1–8.3, 8.8, 8.9, 9.2–9.5): session -> declared tools ->
 * argument schema -> path check -> (for fs.upload: policy type check and user consent) -> executor ->
 * `device.result`. Duplicate `callId` does not execute the operation a second time.
 */
import { homedir } from "node:os";
import { LOCAL_TOOL_SCHEMAS, type DeviceCall, type DeviceResult, type LocalToolName } from "@megabrain/contracts";
import type { ExecutorResponse, RunRequest } from "../../shared/executor-protocol.js";
import type { DenyContext } from "../../shared/fs/deny-list.js";
import { PathError, resolveInRoots, type OpenRoot } from "../../shared/fs/resolve.js";
import type { DeviceCallHandler } from "../core.js";
import type { OpLog } from "./oplog.js";

export type DeviceErrorCode = Extract<DeviceResult, { ok: false }>["error"]["code"];

/** Gateway waits up to 25 s for the result (bridge core); result size must not exceed 512 KB. */
export const BRIDGE = { maxDeadlineMs: 25_000, maxResultBytes: 512 * 1024, keepResultsMs: 120_000 } as const;

export interface Executor {
  request(m: Omit<RunRequest, "id"> & { id: string }): Promise<ExecutorResponse>;
  abort(id: string): void;
}

export interface UploadConsent {
  readonly callId: string;
  readonly rootName: string;
  /** Full file path on the device — user sees exactly what is being uploaded. */
  readonly absPath: string;
  readonly size: number;
  /** Destination in the space (`inbox/...`). */
  readonly target: string;
}

export interface PipelineOptions {
  readonly executor: Executor;
  readonly log: OpLog;
  /** Active shared folders (accessible, with file access enabled). */
  readonly roots: () => readonly (OpenRoot & { readonly name: string })[];
  /** Shared folder is known but currently unavailable (e.g., network drive disconnected). */
  readonly unavailableRoot?: (rootId: string) => boolean;
  /** File access is enabled and policy permits folders. */
  readonly enabled: () => boolean;
  readonly uploadFileTypes: () => readonly string[] | undefined;
  /** User consent to upload a file (main-managed dialog); false if declined or dialog closed. */
  readonly confirmUpload: (c: UploadConsent, signal: AbortSignal) => Promise<boolean>;
  readonly deny?: DenyContext;
  readonly now?: () => number;
}

interface Entry {
  readonly result: Promise<DeviceResult>;
  doneAt?: number;
  readonly abort: AbortController;
}

const fail = (callId: string, code: DeviceErrorCode, message: string): DeviceResult => ({ type: "device.result", callId, ok: false, error: { code, message } });

/** Executor codes -> protocol codes. */
const toProtocol = (code: string): DeviceErrorCode =>
  (["failed", "timeout", "not_found", "denied_by_user", "denied_by_policy", "outside_roots", "too_large", "unsupported"] as const).find((c) => c === code) ??
  (code === "root_unavailable" ? "not_found" : "failed");

export class DevicePipeline implements DeviceCallHandler {
  private readonly calls = new Map<string, Entry>();
  private closed = false;

  constructor(private readonly o: PipelineOptions) {}

  private get now(): number {
    return (this.o.now ?? Date.now)();
  }

  /** Session is active again (after sign-in): call handling resumes. */
  reopen(): void {
    this.closed = false;
  }

  handle(call: DeviceCall, send: (m: DeviceResult) => boolean): void {
    this.gc();
    const known = this.calls.get(call.callId);
    if (known) {
      // Duplicate callId: if completed, return the same result; if in-flight, reply upon completion without re-executing.
      void known.result.then(send);
      return;
    }
    const abort = new AbortController();
    const entry: Entry = { abort, result: this.run(call, abort.signal) };
    this.calls.set(call.callId, entry);
    void entry.result.then((r) => {
      entry.doneAt = this.now;
      send(r);
    });
  }

  abortAll(_reason: string): void {
    this.closed = true;
    for (const e of this.calls.values()) if (e.doneAt === undefined) e.abort.abort();
  }

  private gc(): void {
    for (const [id, e] of this.calls) if (e.doneAt !== undefined && this.now - e.doneAt > BRIDGE.keepResultsMs) this.calls.delete(id);
  }

  private async run(call: DeviceCall, signal: AbortSignal): Promise<DeviceResult> {
    const started = this.now;
    const args = call.args as { root?: unknown; path?: unknown };
    const where = { ...(typeof args.root === "string" ? { root: args.root } : {}), ...(typeof args.path === "string" ? { path: args.path } : {}) };
    const done = (r: DeviceResult, path?: string): DeviceResult => {
      this.o.log.append({
        at: new Date(started).toISOString(),
        callId: call.callId,
        tool: call.tool,
        ...where,
        ...(path !== undefined ? { path } : {}),
        outcome: r.ok ? "ok" : "error",
        ...(r.ok ? {} : { code: r.error.code }),
        durationMs: this.now - started,
      });
      return r;
    };
    try {
      if (this.closed) return done(fail(call.callId, "denied_by_policy", "session is not active"));
      const schema = LOCAL_TOOL_SCHEMAS[call.tool as LocalToolName];
      if (!schema) return done(fail(call.callId, "unsupported", "tool is not supported"));
      const parsed = schema.args.safeParse(call.args);
      if (!parsed.success) return done(fail(call.callId, "failed", "invalid arguments: they do not match the tool description"));
      const a = parsed.data as unknown as { root: string; path: string };
      const roots = this.o.enabled() ? this.o.roots() : [];
      if (this.o.enabled() && !roots.some((r) => r.id === a.root) && this.o.unavailableRoot?.(a.root))
        return done(fail(call.callId, "not_found", "the opened folder is not available"));
      // Tools are declared only when the folder list is non-empty; otherwise the call is not executed.
      if (roots.length === 0) return done(fail(call.callId, "unsupported", "local file tools are not available on this device"));
      const deny = this.o.deny ?? { platform: process.platform, home: homedir() };
      // Path validation in main; the executor repeats it independently.
      let rel: string;
      let absPath: string;
      let size = 0;
      try {
        const r = await resolveInRoots(roots, a.root, a.path, { deny });
        rel = r.rel;
        absPath = r.real;
        size = r.stats.size;
      } catch (e) {
        if (e instanceof PathError) return done(fail(call.callId, toProtocol(e.code), e.message));
        throw e;
      }
      const deadline = Math.min(Date.parse(call.deadline) - this.now, BRIDGE.maxDeadlineMs);
      if (!(deadline > 0)) return done(fail(call.callId, "timeout", "deadline has passed"), rel);

      if (call.tool === "fs.upload") {
        const u = parsed.data as unknown as { targetPath: string; maxBytes: number; expiresAt: string };
        const types = this.o.uploadFileTypes() ?? [];
        // Step 1 before consent and without opening the file: check type by extension and size.
        const ext = absPath.slice(absPath.lastIndexOf(".") + 1).toLowerCase();
        if (!(types.includes("*") || types.map((t) => t.toLowerCase().replace(/^\./, "")).includes(ext)))
          return done(fail(call.callId, "denied_by_policy", "file type is not allowed by the device policy"), rel);
        if (size > u.maxBytes) return done(fail(call.callId, "too_large", "file is larger than allowed for upload"), rel);
        const root = roots.find((r) => r.id === a.root) as OpenRoot & { name: string };
        const ok = await this.o.confirmUpload({ callId: call.callId, rootName: root.name, absPath, size, target: u.targetPath }, signal).catch(() => false);
        if (signal.aborted) return done(fail(call.callId, "failed", "session ended"), rel);
        if (!ok) return done(fail(call.callId, "denied_by_user", "the user declined to send the file"), rel);
      }

      const res = await this.exec(call, roots, deadline, signal);
      if (!res.ok) return done(fail(call.callId, toProtocol(res.error.code), res.error.message), rel);
      const out: DeviceResult = { type: "device.result", callId: call.callId, ok: true, result: res.result };
      if (Buffer.byteLength(JSON.stringify(out)) > BRIDGE.maxResultBytes) return done(fail(call.callId, "too_large", "result is too large; request a smaller range"), rel);
      return done(out, rel);
    } catch {
      return done(fail(call.callId, "failed", "operation failed"));
    }
  }

  private async exec(call: DeviceCall, roots: readonly OpenRoot[], timeoutMs: number, signal: AbortSignal): Promise<ExecutorResponse & { kind: "result" }> {
    const id = call.callId;
    const onAbort = () => this.o.executor.abort(id);
    signal.addEventListener("abort", onAbort, { once: true });
    let timer: NodeJS.Timeout | undefined;
    try {
      const timeout = new Promise<ExecutorResponse & { kind: "result" }>((resolve) => {
        timer = setTimeout(() => {
          this.o.executor.abort(id);
          resolve({ kind: "result", id, ok: false, error: { code: "timeout", message: "operation timed out" } });
        }, timeoutMs);
      });
      const types = this.o.uploadFileTypes();
      const req = this.o.executor.request({
        kind: "run",
        id,
        tool: call.tool,
        args: call.args,
        roots: roots.map((r) => ({ id: r.id, path: r.path })),
        timeoutMs,
        ...(types ? { uploadFileTypes: types } : {}),
      }) as Promise<ExecutorResponse & { kind: "result" }>;
      const r = await Promise.race([req, timeout]);
      if (signal.aborted) return { kind: "result", id, ok: false, error: { code: "failed", message: "session ended" } };
      return r;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }
}
