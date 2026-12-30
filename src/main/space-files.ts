import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { DocBlueprint, DocFidelity, DocImportWarning } from "../shared/docx.js";
import type { ExecutorResponse, RunRequest } from "../shared/executor-protocol.js";
import {
  FilesReply,
  isExtractableDocument,
  type ActiveContextsResponse,
  type ContextBlocksReadOptions,
  type ContextBlocksResponse,
  type ContextMember,
  type ContextMemberInput,
  type ContextMemberRefType,
  type ContextShareMode,
  type ContextShareRecord,
  type ContextShareTargetType,
  type ContextTableResponse,
  type NamedContextDetail,
  type NamedContextSummary,
  type SpaceFile,
} from "../shared/space-files.js";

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
  readonly uploadFileTypes: () => readonly string[] | undefined | Promise<readonly string[]>;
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

  /** Gateway message: `files.*`, `contexts.*`, or `context.blocks.result` response to a pending request. Returns true if handled. */
  onRaw(raw: unknown): boolean {
    const type = (raw as { type?: unknown } | null)?.type;
    if (
      typeof type !== "string" ||
      (!type.startsWith("files.") &&
        !type.startsWith("contexts.") &&
        type !== "context.blocks.result" &&
        type !== "context.table.result")
    ) {
      return false;
    }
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
  async readBlocks(path: string, spaceId?: string, opts?: ContextBlocksReadOptions): Promise<ContextBlocksResponse> {
    const res = await this.request(
      {
        type: "context.blocks",
        path,
        ...(spaceId ? { spaceId } : {}),
        ...(opts?.sourceScope ? { sourceScope: opts.sourceScope } : {}),
        ...(opts?.versionId ? { versionId: opts.versionId } : {}),
        ...(opts?.threadId ? { threadId: opts.threadId } : {}),
        ...(opts?.conversationId ? { conversationId: opts.conversationId } : {}),
      },
      "context.blocks.result",
    );
    return {
      path: res.path,
      mediaType: res.mediaType,
      ...(res.totalPages !== undefined ? { totalPages: res.totalPages } : {}),
      blocks: res.blocks,
      ...(res.verified !== undefined ? { verified: res.verified } : {}),
      ...(res.expiresAt !== undefined ? { expiresAt: res.expiresAt } : {}),
      ...(res.sensitivity !== undefined ? { sensitivity: res.sensitivity } : {}),
    };
  }

  /** Reads structured tabular preview sheets (`context.table` → `context.table.result`). */
  async readTable(path: string, spaceId?: string, opts?: ContextBlocksReadOptions): Promise<ContextTableResponse> {
    const res = await this.request(
      {
        type: "context.table",
        path,
        ...(spaceId ? { spaceId } : {}),
        ...(opts?.sourceScope ? { sourceScope: opts.sourceScope } : {}),
        ...(opts?.versionId ? { versionId: opts.versionId } : {}),
        ...(opts?.threadId ? { threadId: opts.threadId } : {}),
        ...(opts?.conversationId ? { conversationId: opts.conversationId } : {}),
      },
      "context.table.result",
    );
    return {
      path: res.path,
      format: res.format,
      sheets: res.sheets,
      ...(res.verified !== undefined ? { verified: res.verified } : {}),
      ...(res.expiresAt !== undefined ? { expiresAt: res.expiresAt } : {}),
      ...(res.sensitivity !== undefined ? { sensitivity: res.sensitivity } : {}),
    };
  }

  /** Lists named contexts in a personal or shared Space (plus incoming shares when `includeShared` is true). */
  async listContexts(opts?: { spaceId?: string; includeShared?: boolean }): Promise<NamedContextSummary[]> {
    const res = await this.request(
      {
        type: "contexts.list",
        ...(opts?.spaceId ? { spaceId: opts.spaceId } : {}),
        ...(opts?.includeShared !== undefined ? { includeShared: opts.includeShared } : {}),
      },
      "contexts.listing",
    );
    return res.contexts;
  }

  /** Returns active context chips for the current personal chat or Space thread. */
  async activeContexts(opts?: {
    spaceId?: string;
    threadId?: string;
    conversationId?: string;
  }): Promise<ActiveContextsResponse> {
    const res = await this.request(
      {
        type: "contexts.active",
        ...(opts?.spaceId ? { spaceId: opts.spaceId } : {}),
        ...(opts?.threadId ? { threadId: opts.threadId } : {}),
        ...(opts?.conversationId ? { conversationId: opts.conversationId } : {}),
      },
      "contexts.active.result",
    );
    return {
      items: res.items,
      hasDepartmentContext: res.hasDepartmentContext,
      hasCompanyContext: res.hasCompanyContext,
    };
  }

  /** Fetches full details, members, and (for owners/editors) active shares of a named context. */
  async getContext(req: {
    contextId: string;
    spaceId?: string;
    threadId?: string;
    conversationId?: string;
  }): Promise<NamedContextDetail> {
    const res = await this.request(
      {
        type: "contexts.get",
        contextId: req.contextId,
        ...(req.spaceId ? { spaceId: req.spaceId } : {}),
        ...(req.threadId ? { threadId: req.threadId } : {}),
        ...(req.conversationId ? { conversationId: req.conversationId } : {}),
      },
      "contexts.detail",
    );
    return res.context;
  }

  /** Creates a new named context with optional initial member references. */
  async createContext(req: {
    spaceId?: string;
    name: string;
    description?: string;
    threadId?: string;
    members?: ContextMemberInput[];
  }): Promise<NamedContextDetail> {
    const res = await this.request(
      {
        type: "contexts.create",
        name: req.name,
        ...(req.spaceId ? { spaceId: req.spaceId } : {}),
        ...(req.description !== undefined ? { description: req.description } : {}),
        ...(req.threadId ? { threadId: req.threadId } : {}),
        ...(req.members?.length ? { members: req.members } : {}),
      },
      "contexts.created",
    );
    return res.context;
  }

  /** Updates name, description, or archive flag of a named context. */
  async updateContext(req: {
    contextId: string;
    spaceId?: string;
    name?: string;
    description?: string;
    archive?: boolean;
  }): Promise<NamedContextSummary> {
    const res = await this.request(
      {
        type: "contexts.update",
        contextId: req.contextId,
        ...(req.spaceId ? { spaceId: req.spaceId } : {}),
        ...(req.name !== undefined ? { name: req.name } : {}),
        ...(req.description !== undefined ? { description: req.description } : {}),
        ...(req.archive !== undefined ? { archive: req.archive } : {}),
      },
      "contexts.updated",
    );
    return res.context;
  }

  /** Adds reference-only members (files, threads, nested contexts) to a named context. */
  async addContextMembers(req: {
    contextId: string;
    spaceId?: string;
    members: ContextMemberInput[];
  }): Promise<ContextMember[]> {
    const res = await this.request(
      {
        type: "contexts.members.add",
        contextId: req.contextId,
        ...(req.spaceId ? { spaceId: req.spaceId } : {}),
        members: req.members,
      },
      "contexts.members.updated",
    );
    return res.members;
  }

  /** Removes a reference from a named context without deleting the underlying source file/thread. */
  async removeContextMember(req: {
    contextId: string;
    spaceId?: string;
    refType: ContextMemberRefType;
    refScope: string;
    refId: string;
  }): Promise<ContextMember[]> {
    const res = await this.request(
      {
        type: "contexts.members.remove",
        contextId: req.contextId,
        ...(req.spaceId ? { spaceId: req.spaceId } : {}),
        refType: req.refType,
        refScope: req.refScope,
        refId: req.refId,
      },
      "contexts.members.updated",
    );
    return res.members;
  }

  /** Shares a named context (`live` or `snapshot`) with a Space, thread, conversation, or user. */
  async shareContext(req: {
    contextId: string;
    spaceId?: string;
    mode: ContextShareMode;
    targetType: ContextShareTargetType;
    targetId: string;
    expiresAt?: string;
  }): Promise<ContextShareRecord> {
    const res = await this.request(
      {
        type: "contexts.share",
        contextId: req.contextId,
        ...(req.spaceId ? { spaceId: req.spaceId } : {}),
        mode: req.mode,
        targetType: req.targetType,
        targetId: req.targetId,
        ...(req.expiresAt ? { expiresAt: req.expiresAt } : {}),
      },
      "contexts.shared",
    );
    return res.share;
  }

  /** Revokes an active share grant immediately. */
  async revokeContextShare(req: {
    contextId: string;
    shareId: string;
    spaceId?: string;
  }): Promise<{ contextId: string; shareId: string }> {
    const res = await this.request(
      {
        type: "contexts.share.revoke",
        contextId: req.contextId,
        shareId: req.shareId,
        ...(req.spaceId ? { spaceId: req.spaceId } : {}),
      },
      "contexts.share.revoked",
    );
    return { contextId: res.contextId, shareId: res.shareId };
  }

  /** Extracts per-page PDF text inside the isolated executor using direct Uint8Array transfer (no base64, no temp files). */
  async extractPdfPages(data: Uint8Array): Promise<{ pages: { page: number; text: string }[]; totalPages: number }> {
    const res = await this.o.executor.request({
      kind: "run",
      tool: "internal.extractPdfPages",
      args: { bytes: data },
      roots: [],
      timeoutMs: 60_000,
    });
    if (res.kind !== "result") throw new SpaceFilesError("failed", "executor did not answer");
    if (!res.ok) throw new SpaceFilesError(res.error.code, res.error.message);
    return res.result as { pages: { page: number; text: string }[]; totalPages: number };
  }

  /** Parses an untrusted `.docx` buffer inside the isolated executor using direct Uint8Array transfer. */
  async parseDocx(data: Uint8Array): Promise<{
    blueprint: DocBlueprint;
    fidelity: DocFidelity;
    warnings: DocImportWarning[];
    wordCount: number;
    sectionsCount: number;
    estimatedPages: number;
    size: number;
  }> {
    const res = await this.o.executor.request({
      kind: "run",
      tool: "internal.parseDocx",
      args: { bytes: data },
      roots: [],
      timeoutMs: 60_000,
    });
    if (res.kind !== "result") throw new SpaceFilesError("failed", "executor did not answer");
    if (!res.ok) throw new SpaceFilesError(res.error.code, res.error.message);
    return res.result as {
      blueprint: DocBlueprint;
      fidelity: DocFidelity;
      warnings: DocImportWarning[];
      wordCount: number;
      sectionsCount: number;
      estimatedPages: number;
      size: number;
    };
  }

  /** Compiles a validated `DocBlueprint` v1 into `.docx` bytes inside the isolated executor (returns direct Uint8Array). */
  async compileDocx(blueprint: DocBlueprint): Promise<{
    bytes: Uint8Array;
    sha256: string;
    wordCount: number;
    sectionsCount: number;
    estimatedPages: number;
  }> {
    const res = await this.o.executor.request({
      kind: "run",
      tool: "internal.compileDocx",
      args: { blueprint },
      roots: [],
      timeoutMs: 60_000,
    });
    if (res.kind !== "result") throw new SpaceFilesError("failed", "executor did not answer");
    if (!res.ok) throw new SpaceFilesError(res.error.code, res.error.message);
    return res.result as {
      bytes: Uint8Array;
      sha256: string;
      wordCount: number;
      sectionsCount: number;
      estimatedPages: number;
    };
  }

  /** Parses `.xlsx`/`.csv`/`.tsv` tabular bytes inside the isolated executor using direct Uint8Array transfer. */
  async parseTabular(path: string, data: Uint8Array, maxRowsPerSheet?: number): Promise<ContextTableResponse> {
    const res = await this.o.executor.request({
      kind: "run",
      tool: "internal.parseTabular",
      args: { path, bytes: data, ...(maxRowsPerSheet !== undefined ? { maxRowsPerSheet } : {}) },
      roots: [],
      timeoutMs: 60_000,
    });
    if (res.kind !== "result") throw new SpaceFilesError("failed", "executor did not answer");
    if (!res.ok) throw new SpaceFilesError(res.error.code, res.error.message);
    return res.result as ContextTableResponse;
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
    const types = await this.o.uploadFileTypes();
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

  /** Extracts PDF, DOCX, and XLSX text in the worker in a single call (`internal.extractDocumentText`); upload failure is non-blocking. */
  private async extract(roots: RunRequest["roots"], name: string, preview = false): Promise<string | undefined> {
    const r = await this.o.executor.request({
      kind: "run",
      tool: "internal.extractDocumentText",
      args: { root: ROOT_ID, path: name, maxChars: MAX_TEXT },
      roots,
      timeoutMs: 60_000,
    });
    if (r.kind !== "result" || !r.ok) {
      if (preview) throw new SpaceFilesError(r.kind === "result" ? r.error.code : "failed", "document preview failed");
      return undefined;
    }
    const part = r.result as { text: string; truncated: boolean };
    if (preview && (part.text.length > MAX_TEXT || part.truncated)) {
      throw new SpaceFilesError("too_large", "document text is too large");
    }
    return part.text.slice(0, MAX_TEXT) || undefined;
  }
}
