/**
 * Phase 1 file tools in the executor process (tasks 8.4–8.8, 9.3, 9.4): `fs.list`, `fs.stat`,
 * `fs.search`, `fs.read`, `fs.upload`. The executor re-validates paths itself (design, decision 1) and never returns
 * more content than requested.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { opendir, readdir, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { Readable } from "node:stream";
import { LOCAL_TOOL_SCHEMAS, type LocalToolName } from "@megabrain/contracts";
import { deniedEntry, type DenyContext } from "../shared/fs/deny-list.js";
import { openVerified, PathError, resolveInRoots, type OpenRoot, type ResolvedPath } from "../shared/fs/resolve.js";
import { extOf, extractTextCached, looksBinary, UnsupportedFormatError } from "./extract.js";
import { signatureMatches } from "./signature.js";

/** Default limits (design, decision 6; test-plan, criterion 8). */
export const LIMITS = {
  readChars: 262_144,
  listPage: 1000,
  searchMatches: 200,
  searchMs: 10_000,
  /** Files larger than this are skipped during content search. */
  searchFileBytes: 5 * 1024 * 1024,
  /** Documents larger than this are not parsed (protects the executor process). */
  extractBytes: 50 * 1024 * 1024,
} as const;

/** Dependency and service directories skipped during search. */
const SKIP_DIRS = new Set(["node_modules", ".git", ".svn", ".hg", "__pycache__", ".venv", "venv", ".tox", ".cache", "dist", "build", ".next", "target", ".gradle", ".idea"]);

export class ToolError extends Error {
  constructor(
    readonly code: "denied_by_user" | "denied_by_policy" | "outside_roots" | "not_found" | "too_large" | "unsupported" | "timeout" | "failed" | "invalid_args" | "root_unavailable",
    message: string,
  ) {
    super(message);
  }
}

export interface ToolContext {
  readonly roots: readonly OpenRoot[];
  readonly deny: DenyContext;
  readonly signal: AbortSignal;
  /** Extensions allowed for upload by policy (`*` for any). */
  readonly uploadFileTypes?: readonly string[];
  /** For race condition tests. */
  readonly betweenCheckAndOpen?: () => Promise<void>;
}

const resolveArgs = async (ctx: ToolContext, root: string, path: string): Promise<ResolvedPath> => {
  try {
    return await resolveInRoots(ctx.roots, root, path, { deny: ctx.deny, ...(ctx.betweenCheckAndOpen ? { betweenCheckAndOpen: ctx.betweenCheckAndOpen } : {}) });
  } catch (e) {
    if (e instanceof PathError)
      throw new ToolError(e.code === "root_unavailable" ? "not_found" : e.code, e.code === "root_unavailable" ? "the opened folder is not available" : e.message);
    throw e;
  }
};
const abortCheck = (s: AbortSignal) => {
  if (s.aborted) throw new ToolError("timeout", "operation aborted");
};

async function fsList(args: unknown, ctx: ToolContext) {
  const a = LOCAL_TOOL_SCHEMAS["fs.list"].args.parse(args);
  const r = await resolveArgs(ctx, a.root, a.path);
  if (!r.stats.isDirectory()) throw new ToolError("invalid_args", "not a folder");
  const names = (await readdir(r.real)).filter((n) => !deniedEntry(r.real, n, ctx.deny)).sort((x, y) => x.localeCompare(y));
  const start = a.page ? Number.parseInt(a.page, 10) || 0 : 0;
  const slice = names.slice(start, start + LIMITS.listPage);
  const entries = [];
  for (const name of slice) {
    abortCheck(ctx.signal);
    const st = await stat(join(r.real, name)).catch(() => null);
    if (!st) continue;
    entries.push({
      name,
      path: posix.join(r.rel, name),
      kind: st.isDirectory() ? ("dir" as const) : ("file" as const),
      ...(st.isFile() ? { size: st.size } : {}),
      modifiedAt: st.mtime.toISOString(),
    });
  }
  const next = start + LIMITS.listPage < names.length ? String(start + LIMITS.listPage) : undefined;
  return { entries, ...(next ? { nextPage: next } : {}), path: r.rel };
}

async function fsStat(args: unknown, ctx: ToolContext) {
  const a = LOCAL_TOOL_SCHEMAS["fs.stat"].args.parse(args);
  const r = await resolveArgs(ctx, a.root, a.path);
  const name = posix.basename(r.rel) || r.root.id;
  return {
    name,
    path: r.rel,
    kind: r.stats.isDirectory() ? ("dir" as const) : ("file" as const),
    ...(r.stats.isFile() ? { size: r.stats.size } : {}),
    modifiedAt: r.stats.mtime.toISOString(),
  };
}

async function fsSearch(args: unknown, ctx: ToolContext) {
  const a = LOCAL_TOOL_SCHEMAS["fs.search"].args.parse(args);
  const base = await resolveArgs(ctx, a.root, a.path);
  if (!base.stats.isDirectory()) throw new ToolError("invalid_args", "not a folder");
  const limit = Math.min(a.limit, LIMITS.searchMatches);
  const q = a.query.toLocaleLowerCase();
  const started = Date.now();
  const matches: { path: string; kind: "file" | "dir"; snippet?: string }[] = [];
  let truncated = false;
  const stack: { abs: string; rel: string }[] = [{ abs: base.real, rel: base.rel }];
  outer: while (stack.length > 0) {
    const dir = stack.pop() as { abs: string; rel: string };
    let handle;
    try {
      handle = await opendir(dir.abs);
    } catch {
      continue;
    }
    for await (const ent of handle) {
      if (ctx.signal.aborted || Date.now() - started > LIMITS.searchMs) {
        // Timed out — return matches found so far marked as truncated.
        truncated = true;
        break outer;
      }
      if (deniedEntry(dir.abs, ent.name, ctx.deny)) continue;
      const abs = join(dir.abs, ent.name);
      const rel = posix.join(dir.rel, ent.name);
      if (ent.isSymbolicLink()) continue; // symlinks are not followed during traversal
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(ent.name)) continue;
        if (ent.name.toLocaleLowerCase().includes(q)) matches.push({ path: rel, kind: "dir" });
        stack.push({ abs, rel });
      } else if (ent.isFile()) {
        if (ent.name.toLocaleLowerCase().includes(q)) matches.push({ path: rel, kind: "file" });
        else if (a.content) {
          const snippet = await contentMatch(abs, q).catch(() => null);
          if (snippet !== null) matches.push({ path: rel, kind: "file", snippet });
        }
      }
      if (matches.length >= limit) {
        truncated = true;
        break outer;
      }
    }
  }
  return { matches: matches.slice(0, limit), truncated };
}

/** Streaming content search in a text file; snippet captures surrounding context of the match. */
async function contentMatch(abs: string, q: string): Promise<string | null> {
  const st = await stat(abs);
  if (st.size > LIMITS.searchFileBytes || st.size === 0) return null;
  let carry = "";
  let first = true;
  for await (const chunk of createReadStream(abs, { highWaterMark: 64 * 1024 })) {
    const buf = chunk as Buffer;
    if (first && looksBinary(buf)) return null;
    first = false;
    const text = carry + buf.toString("utf8");
    const i = text.toLocaleLowerCase().indexOf(q);
    if (i !== -1)
      return text
        .slice(Math.max(0, i - 80), i + q.length + 80)
        .replace(/\s+/g, " ")
        .trim();
    carry = text.slice(-q.length - 80);
  }
  return null;
}

async function fsRead(args: unknown, ctx: ToolContext) {
  const a = LOCAL_TOOL_SCHEMAS["fs.read"].args.parse(args);
  const r = await resolveArgs(ctx, a.root, a.path);
  if (!r.stats.isFile()) throw new ToolError("invalid_args", "not a file");
  if (r.stats.size > LIMITS.extractBytes) throw new ToolError("too_large", "file is too large to read; use fs.upload");
  const fh = await openVerified(r, { deny: ctx.deny, ...(ctx.betweenCheckAndOpen ? { betweenCheckAndOpen: ctx.betweenCheckAndOpen } : {}) }).catch((e: unknown) => {
    throw e instanceof PathError ? new ToolError(e.code === "root_unavailable" ? "not_found" : e.code, e.message) : e;
  });
  let data: Buffer;
  try {
    data = await fh.readFile();
  } finally {
    await fh.close();
  }
  abortCheck(ctx.signal);
  let extracted: { text: string; mediaType: string };
  try {
    extracted = await extractTextCached(r.real, { mtimeMs: r.stats.mtimeMs, size: r.stats.size }, data);
  } catch (e) {
    if (e instanceof UnsupportedFormatError) throw new ToolError("unsupported", "format is not supported; use fs.upload to send the whole file");
    throw new ToolError("failed", "could not extract text from the document");
  }
  const total = extracted.text.length;
  const length = Math.min(a.length ?? LIMITS.readChars, LIMITS.readChars);
  const text = extracted.text.slice(a.offset, a.offset + length);
  const end = a.offset + text.length;
  return {
    text,
    offset: a.offset,
    total,
    truncated: end < total,
    mediaType: extracted.mediaType,
    // Audit metadata: normalized path and file hash (task 8.8).
    path: r.rel,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
}

const MAX_DOCUMENT_EXTRACT_CHARS = 2_000_000;

/**
 * Single-shot document text extraction for `SpaceFiles.extract` (`internal.extractDocumentText`).
 * Enforces the same `resolveArgs` + `openVerified` + `LIMITS.extractBytes` guards as `fs.read`,
 * but returns up to `maxChars` (<= 2,000,000) in one call so large documents are parsed once.
 */
export async function extractDocumentText(args: unknown, ctx: ToolContext) {
  const rec = args as { root?: unknown; path?: unknown; maxChars?: unknown } | null;
  if (!rec || typeof rec.root !== "string" || typeof rec.path !== "string") {
    throw new ToolError("invalid_args", "root and path are required");
  }
  const rawMax = typeof rec.maxChars === "number" && Number.isInteger(rec.maxChars) && rec.maxChars > 0 ? rec.maxChars : MAX_DOCUMENT_EXTRACT_CHARS;
  const maxChars = Math.min(rawMax, MAX_DOCUMENT_EXTRACT_CHARS);
  const r = await resolveArgs(ctx, rec.root, rec.path);
  if (!r.stats.isFile()) throw new ToolError("invalid_args", "not a file");
  if (r.stats.size > LIMITS.extractBytes) throw new ToolError("too_large", "file is too large to read; use fs.upload");
  const fh = await openVerified(r, { deny: ctx.deny, ...(ctx.betweenCheckAndOpen ? { betweenCheckAndOpen: ctx.betweenCheckAndOpen } : {}) }).catch((e: unknown) => {
    throw e instanceof PathError ? new ToolError(e.code === "root_unavailable" ? "not_found" : e.code, e.message) : e;
  });
  let data: Buffer;
  try {
    data = await fh.readFile();
  } finally {
    await fh.close();
  }
  abortCheck(ctx.signal);
  let extracted: { text: string; mediaType: string };
  try {
    extracted = await extractTextCached(r.real, { mtimeMs: r.stats.mtimeMs, size: r.stats.size }, data);
  } catch (e) {
    if (e instanceof UnsupportedFormatError) throw new ToolError("unsupported", "format is not supported; use fs.upload to send the whole file");
    throw new ToolError("failed", "could not extract text from the document");
  }
  const total = extracted.text.length;
  const text = extracted.text.slice(0, maxChars);
  return {
    text,
    total,
    truncated: total > maxChars,
    mediaType: extracted.mediaType,
    path: r.rel,
  };
}

/** Policy extension check — before approval, without opening the file (task 9.5, step 1). */
export function uploadExtensionAllowed(path: string, types: readonly string[] | undefined): boolean {
  if (!types || types.length === 0) return false;
  if (types.includes("*")) return true;
  return types.map((t) => t.toLowerCase().replace(/^\./, "")).includes(extOf(path));
}

/** Pre-approval check for `fs.upload`: path, blocklist, type, size. Does not open the file. */
export async function uploadPrecheck(args: unknown, ctx: ToolContext): Promise<{ path: string; size: number; target: string; absPath: string }> {
  const a = LOCAL_TOOL_SCHEMAS["fs.upload"].args.parse(args);
  const r = await resolveArgs(ctx, a.root, a.path);
  if (!r.stats.isFile()) throw new ToolError("invalid_args", "not a file");
  if (!uploadExtensionAllowed(r.real, ctx.uploadFileTypes)) throw new ToolError("denied_by_policy", "file type is not allowed by the device policy");
  if (r.stats.size > a.maxBytes) throw new ToolError("too_large", "file is larger than allowed for upload");
  if (Date.parse(a.expiresAt) <= Date.now()) throw new ToolError("failed", "upload link has expired");
  return { path: r.rel, size: r.stats.size, target: a.targetPath, absPath: r.real };
}

/** Upload after user approval: signature check, streaming upload with hash calculation (tasks 9.3–9.5). */
async function fsUpload(args: unknown, ctx: ToolContext) {
  const a = LOCAL_TOOL_SCHEMAS["fs.upload"].args.parse(args);
  await uploadPrecheck(args, ctx);
  const r = await resolveArgs(ctx, a.root, a.path);
  const fh = await openVerified(r, { deny: ctx.deny }).catch((e: unknown) => {
    throw e instanceof PathError ? new ToolError(e.code === "root_unavailable" ? "not_found" : e.code, e.message) : e;
  });
  try {
    const head = Buffer.alloc(Math.min(8192, r.stats.size));
    await fh.read(head, 0, head.length, 0);
    // Extension/content mismatch — rejected by policy; zero bytes transferred.
    if (!signatureMatches(extOf(r.real), head)) throw new ToolError("denied_by_policy", "file content does not match its type");
    const before = await fh.stat();
    const hash = createHash("sha256");
    let size = 0;
    const source = fh.createReadStream({ start: 0, autoClose: false, highWaterMark: 256 * 1024 });
    const counted = source.map((chunk: Buffer) => {
      hash.update(chunk);
      size += chunk.length;
      if (size > a.maxBytes) throw new ToolError("too_large", "file grew beyond the allowed size");
      return chunk;
    });
    let res: Response;
    try {
      res = await fetch(a.uploadUrl, {
        redirect: "error",
        method: "PUT",
        body: Readable.toWeb(counted) as unknown as BodyInit,
        headers: { "content-type": "application/octet-stream", "content-length": String(before.size) },
        signal: ctx.signal,
        duplex: "half",
      } as RequestInit);
    } catch (e) {
      if (e instanceof ToolError) throw e;
      throw new ToolError(ctx.signal.aborted ? "timeout" : "failed", "upload was interrupted");
    }
    if (!res.ok) throw new ToolError("failed", `upload rejected by storage (${res.status})`);
    const after = await stat(r.real);
    // File changed during upload — error, upload is not confirmed.
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || size !== before.size) throw new ToolError("failed", "file changed during upload");
    return { size, sha256: hash.digest("hex") };
  } finally {
    await fh.close();
  }
}

export const TOOLS: Record<LocalToolName, (args: unknown, ctx: ToolContext) => Promise<unknown>> = {
  "fs.list": fsList,
  "fs.stat": fsStat,
  "fs.search": fsSearch,
  "fs.read": fsRead,
  "fs.upload": fsUpload,
};
