import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { ExecutorResponse, RunRequest } from "../shared/executor-protocol.js";
import { FilesReply, isExtractableDocument, type ContextBlocksResponse, type SpaceFile } from "../shared/space-files.js";

/** File operation error for the UI: code and message. */
export class SpaceFilesError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SpaceFilesError";
  }
}

export interface SpaceWriteOptions {
  readonly encoding?: "utf8" | "base64";
  readonly expectedSha256?: string;
}

export interface SpaceFilesOptions {
  /** Sends a message to the gateway; returns false if disconnected. */
  readonly send: (m: Record<string, unknown>) => boolean;
  /** Worker: upload and text extraction run here, just like `fs.upload` and `fs.read`. */
  readonly executor: { request(m: Omit<RunRequest, "id">): Promise<ExecutorResponse> };
  /** File types allowed by device policy. */
  readonly uploadFileTypes: () => readonly string[] | undefined;
  readonly timeoutMs?: number;
}

/** Extracted text limit in characters (matches what the gateway accepts). */
const MAX_TEXT = 2_000_000;
const ROOT_ID = "attach";

type Pending = { resolve: (r: FilesReply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/**
 * Owner space files via the gateway (spec `conversation`, "Files and Attachments"): listing, uploading a
 * user-selected file, and temporary download URLs. The worker reads the file itself; main only sees the path.
 */
export class SpaceFiles {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly o: SpaceFilesOptions) {}

  /** Gateway message: `files.*` or `context.blocks.result` response to a pending request. Returns true if handled. */
  onRaw(raw: unknown): boolean {
    const type = (raw as { type?: unknown } | null)?.type;
    if (typeof type !== "string" || (!type.startsWith("files.") && type !== "context.blocks.result")) return false;
    const r = FilesReply.safeParse(raw);
    if (!r.success) return true;
    const p = this.pending.get(r.data.requestId);
    if (p) {
      this.pending.delete(r.data.requestId);
      clearTimeout(p.timer);
      p.resolve(r.data);
    }
    return true;
  }

  /** Gateway `error` referencing a pending request. Returns true if the error belongs to files. */
  onError(e: { code: string; message: string; ref?: string }): boolean {
    const p = e.ref ? this.pending.get(e.ref) : undefined;
    if (!p || !e.ref) return false;
    this.pending.delete(e.ref);
    clearTimeout(p.timer);
    p.reject(new SpaceFilesError(e.code, e.message));
    return true;
  }

  /** Connection lost or session ended: fails all pending requests. */
  abortAll(reason: string): void {
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new SpaceFilesError("unavailable", reason));
      this.pending.delete(id);
    }
  }

  private request<T extends FilesReply["type"]>(m: Record<string, unknown> & { type: string }, expect: T): Promise<Extract<FilesReply, { type: T }>> {
    const requestId = `f-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new SpaceFilesError("timeout", "no response from the server"));
      }, this.o.timeoutMs ?? 30_000);
      this.pending.set(requestId, {
        resolve: (r) => (r.type === expect ? resolve(r as Extract<FilesReply, { type: T }>) : reject(new SpaceFilesError("internal", `unexpected ${r.type}`))),
        reject,
        timer,
      });
      if (!this.o.send({ ...m, requestId })) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(new SpaceFilesError("offline", "no connection to the server"));
      }
    });
  }

  async list(prefix?: string, spaceId?: string): Promise<SpaceFile[]> {
    return (await this.request({ type: "files.list", ...(prefix ? { prefix } : {}), ...(spaceId ? { spaceId } : {}) }, "files.listing")).files;
  }

  /** Writes a space text or binary (`encoding: "base64"`) file (creates a new version). */
  async write(path: string, content: string, mediaType?: string, spaceId?: string, opts?: SpaceWriteOptions): Promise<SpaceFile> {
    return (
      await this.request(
        {
          type: "files.write",
          path,
          content,
          ...(mediaType ? { mediaType } : {}),
          ...(spaceId ? { spaceId } : {}),
          ...(opts?.encoding ? { encoding: opts.encoding } : {}),
          ...(opts?.expectedSha256 ? { expectedSha256: opts.expectedSha256 } : {}),
        },
        "files.written",
      )
    ).file;
  }

  /** Deletes a space file; previous versions remain on the server. */
  async delete(path: string, spaceId?: string): Promise<void> {
    await this.request({ type: "files.delete", path, ...(spaceId ? { spaceId } : {}) }, "files.deleted");
  }

  async downloadUrl(path: string, spaceId?: string): Promise<string> {
    return (await this.request({ type: "files.download", path, ...(spaceId ? { spaceId } : {}) }, "files.download.ready")).url;
  }

  /** Reads extracted per-page structural blocks from the gateway (`context.blocks` → `context.blocks.result`). */
  async readBlocks(path: string, spaceId?: string): Promise<ContextBlocksResponse> {
    const res = await this.request(
      { type: "context.blocks", path, ...(spaceId ? { spaceId } : {}) },
      "context.blocks.result",
    );
    return {
      path: res.path,
      mediaType: res.mediaType,
      ...(res.totalPages !== undefined ? { totalPages: res.totalPages } : {}),
      blocks: res.blocks,
    };
  }

  /** Extracts per-page PDF text inside the isolated executor without writing temporary files to disk. */
  async extractPdfPages(data: Uint8Array): Promise<{ pages: { page: number; text: string }[]; totalPages: number }> {
    const res = await this.o.executor.request({
      kind: "run",
      tool: "internal.extractPdfPages",
      args: { base64: Buffer.from(data).toString("base64") },
      roots: [],
      timeoutMs: 60_000,
    });
    if (res.kind !== "result") throw new SpaceFilesError("failed", "executor did not answer");
    if (!res.ok) throw new SpaceFilesError(res.error.code, res.error.message);
    return res.result as { pages: { page: number; text: string }[]; totalPages: number };
  }

  /**
   * Uploads a user-selected file (picker dialog or drag-and-drop): gateway URL, worker upload
   * with denylist, type, and signature checks, document text, and size and hash verification.
   */
  async upload(absPath: string, size: number, spaceId?: string, originThreadId?: string): Promise<SpaceFile> {
    const resolvedPath = await realpath(absPath).catch(() => absPath);
    const roots = [{ id: ROOT_ID, path: dirname(resolvedPath) }];
    const name = basename(absPath);
    const execPath = basename(resolvedPath);
    const types = this.o.uploadFileTypes();
    const ready = await this.request(
      { type: "files.upload", name, size, ...(spaceId ? { spaceId } : {}), ...(spaceId && originThreadId ? { originThreadId } : {}) },
      "files.upload.ready",
    );
    const up = await this.o.executor.request({
      kind: "run",
      tool: "fs.upload",
      args: { root: ROOT_ID, path: execPath, uploadUrl: ready.url, targetPath: ready.targetPath, expiresAt: ready.expiresAt, maxBytes: ready.maxBytes },
      roots,
      timeoutMs: 10 * 60_000,
      ...(types ? { uploadFileTypes: types } : {}),
    });
    if (up.kind !== "result") throw new SpaceFilesError("failed", "executor did not answer");
    if (!up.ok) throw new SpaceFilesError(up.error.code, up.error.message);
    const { size: sent, sha256 } = up.result as { size: number; sha256: string };
    const text = isExtractableDocument(name) ? await this.extract(roots, execPath) : undefined;
    const done = await this.request(
      { type: "files.upload.confirm", uploadId: ready.uploadId, size: sent, sha256, ...(text ? { text } : {}), ...(spaceId ? { spaceId } : {}) },
      "files.uploaded",
    );
    return done.file;
  }

  /** Use the same isolated parser for a downloaded document as for uploaded attachments. */
  async previewDocument(absPath: string): Promise<string> {
    if (!isExtractableDocument(absPath)) throw new SpaceFilesError("unsupported", "unsupported document");
    const path = await realpath(absPath);
    const text = await this.extract([{ id: ROOT_ID, path: dirname(path) }], basename(path), true);
    if (!text?.trim()) throw new SpaceFilesError("unsupported", "no text available");
    return text;
  }

  /** Extracts PDF, DOCX, and XLSX text in the worker in `fs.read` chunks; extraction failure does not block the upload. */
  private async extract(roots: RunRequest["roots"], name: string, preview = false): Promise<string | undefined> {
    let text = "";
    for (let offset = 0; text.length < MAX_TEXT;) {
      const r = await this.o.executor.request({ kind: "run", tool: "fs.read", args: { root: ROOT_ID, path: name, offset }, roots, timeoutMs: 60_000 });
      if (r.kind !== "result" || !r.ok) {
        if (preview) throw new SpaceFilesError(r.kind === "result" ? r.error.code : "failed", "document preview failed");
        return text || undefined;
      }
      const part = r.result as { text: string; truncated: boolean };
      text += part.text;
      if (preview && (text.length > MAX_TEXT || (text.length === MAX_TEXT && part.truncated))) {
        throw new SpaceFilesError("too_large", "document text is too large");
      }
      if (!part.truncated || part.text.length === 0) break;
      offset += part.text.length;
    }
    return text.slice(0, MAX_TEXT) || undefined;
  }
}
