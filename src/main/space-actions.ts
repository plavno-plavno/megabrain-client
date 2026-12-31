import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import {
  DOCX_MAX_BYTES,
  DOCX_MIME,
  isDocxPath,
  type DocBlueprint,
  type DocTemplateId,
  type DocxCreateResult,
  type DocxReadResult,
  type DocxWriteResult,
} from "../shared/docx.js";
import { compileDocx, createBlueprintFromTemplate, DocxKitError, parseDocx } from "../shared/docx-kit/index.js";
import {
  isHtmlPath,
  PAGE_PREVIEW_MAX_BYTES,
  PAGE_REPORT_MAX_BYTES,
  PAGE_THUMBNAIL_MAX_BYTES,
  PageVerificationReport,
} from "../shared/page-agent.js";
import { parseSpaceStreamKey } from "../shared/spaces.js";
import {
  fileName,
  isExtractableDocument,
  isPdfPath,
  isTabularPath,
  isTextPreviewablePath,
  type ContextBlocksReadOptions,
  type ContextBlocksResponse,
  type ContextTableResponse,
  type SpaceFile,
  type SpaceFilePreview,
} from "../shared/space-files.js";
import type { UiEvent } from "../shared/ui.js";
import { SpaceFilesError, type SpaceFiles } from "./space-files.js";
import { ByteLruCache } from "./byte-lru-cache.js";
import { parseTabularPreviewInMain } from "./tabular-preview.js";

/** Attachments per message — no more than what the gateway accepts. */
export const MAX_ATTACHMENTS = 10;
/** Workspace file download limit, bytes. */
const MAX_DOWNLOAD = 200 * 1024 * 1024;
/** Markdown file preview limit in the UI, bytes. */
const MAX_PREVIEW = 2 * 1024 * 1024;
const MAX_BINARY_PREVIEW = 10 * 1024 * 1024;
/**
 * File types safe to open with the system default app immediately after download. Executables and scripts
 * (which the agent might save) are only saved: opening them would execute them.
 */
const OPENABLE = /\.(pdf|txt|md|csv|json|xml|html?|docx?|xlsx?|pptx?|odt|ods|odp|rtf|png|jpe?g|gif|webp|bmp|svg)$/i;

export const canOpen = (path: string): boolean => OPENABLE.test(path);

export interface SpaceActionsDeps {
  readonly files: Pick<SpaceFiles, "upload" | "downloadUrl"> &
    Partial<
      Pick<
        SpaceFiles,
        "write" | "previewDocument" | "list" | "readBlocks" | "readTable" | "extractPdfPages" | "parseDocx" | "compileDocx" | "parseTabular"
      >
    >;
  readonly emit: (e: UiEvent) => void;
  /** Directory for files to be opened (temporary). */
  readonly tempDir: () => string;
  /** User's Downloads folder — default path in the save dialog. */
  readonly downloadsDir: () => string;
  readonly pickFiles: () => Promise<string[]>;
  readonly pickSavePath: (defaultPath: string) => Promise<string | undefined>;
  readonly openPath: (path: string) => Promise<string>;
  readonly fetch?: typeof fetch;
  readonly cache?: ByteLruCache;
  readonly log?: (msg: string) => void;
  readonly tr?: (key: string) => string;
}

function uploadThread(target?: { spaceId?: string; streamKey?: string; originThreadId?: string }): string | undefined {
  if (!target?.spaceId) return undefined;
  if (target.originThreadId) return target.originThreadId;
  if (!target.streamKey) return undefined;
  const stream = parseSpaceStreamKey(target.streamKey);
  return stream?.spaceId === target.spaceId ? stream.threadId : undefined;
}

function cacheKeyFor(path: string, spaceId?: string): string {
  return `${spaceId ?? "personal"}\0${path}`;
}

/** User actions on space files: attach, open, save. */
export class SpaceActions {
  private readonly cache: ByteLruCache;

  constructor(private readonly d: SpaceActionsDeps) {
    this.cache = d.cache ?? new ByteLruCache();
  }

  /** Invalidates a single cached file download (called on local writes, deletes, conflicts, and artifact updates). */
  invalidateCache(path: string, spaceId?: string): void {
    this.cache.delete(cacheKeyFor(path, spaceId));
  }

  /** Invalidates all cached downloads belonging to a revoked/archived collaborative space. */
  invalidateSpaceCache(spaceId: string): void {
    this.cache.deleteByPrefix(`${spaceId}\0`);
  }

  /** Clears the entire in-memory download cache (called on logout or session invalidation). */
  clearCache(): void {
    this.cache.clear();
  }

  /** Files from the system file picker dialog. Returns attachment IDs; upload progress is reported via `attachment` events. */
  async attachPicked(opts?: { spaceId?: string; streamKey?: string; originThreadId?: string }): Promise<string[]> {
    return this.attachPaths(await this.d.pickFiles(), opts);
  }

  /** Uploads each file to `inbox/`: attachment state arrives via events, and an error on one file does not block others. */
  async attachPaths(paths: readonly string[], opts?: { spaceId?: string; streamKey?: string; originThreadId?: string }): Promise<string[]> {
    const tag = {
      ...(opts?.streamKey ? { streamKey: opts.streamKey } : {}),
      ...(opts?.spaceId ? { spaceId: opts.spaceId } : {}),
    };
    this.d.log?.(`[attach] attachPaths count=${paths.length} space=${Boolean(opts?.spaceId)} stream=${Boolean(opts?.streamKey)}`);
    const ids: string[] = [];
    for (const p of paths.slice(0, MAX_ATTACHMENTS)) {
      const id = `a-${randomUUID()}`;
      ids.push(id);
      const name = basename(p);
      let size = 0;
      try {
        const st = await stat(p);
        if (!st.isFile()) throw new SpaceFilesError("invalid_args", "not a file");
        size = st.size;
      } catch (e) {
        const code = e instanceof SpaceFilesError ? e.code : ((e as NodeJS.ErrnoException)?.code ?? "not_found");
        console.warn(`[attach] stat failed: ${code}`);
        this.d.emit({ kind: "attachment", ...tag, id, name, size, state: "failed", error: e instanceof SpaceFilesError ? e.code : "not_found" });
        continue;
      }
      this.d.log?.(`[attach] uploading size=${size} space=${Boolean(opts?.spaceId)}`);
      this.d.emit({ kind: "attachment", ...tag, id, name, size, state: "uploading" });
      void this.d.files.upload(p, size, opts?.spaceId, uploadThread(opts)).then(
        (f) => {
          this.d.log?.(`[attach] upload ready size=${f.size} space=${Boolean(opts?.spaceId)}`);
          this.d.emit({ kind: "attachment", ...tag, id, name, size: f.size, state: "ready", path: f.path });
        },
        (e: unknown) => {
          // Log only the code and message from the server or worker: never the file path or contents.
          console.warn(`[attach] upload failed: ${e instanceof SpaceFilesError ? e.code : "failed"}: ${e instanceof Error ? e.message : String(e)}`);
          this.d.emit({ kind: "attachment", ...tag, id, name, size, state: "failed", error: e instanceof SpaceFilesError ? e.code : "failed" });
        },
      );
    }
    return ids;
  }

  /** Uploads attachments from memory (a screenshot/file from the clipboard or drag-and-drop without an on-disk path). */
  async attachBuffers(
    files: readonly { name: string; data: Uint8Array }[],
    opts?: { spaceId?: string; streamKey?: string; originThreadId?: string },
  ): Promise<string[]> {
    const tag = {
      ...(opts?.streamKey ? { streamKey: opts.streamKey } : {}),
      ...(opts?.spaceId ? { spaceId: opts.spaceId } : {}),
    };
    this.d.log?.(`[attach] attachBuffers count=${files.length} space=${Boolean(opts?.spaceId)} stream=${Boolean(opts?.streamKey)}`);
    const ids: string[] = [];
    for (const f of files.slice(0, MAX_ATTACHMENTS)) {
      const id = `a-${randomUUID()}`;
      ids.push(id);
      const name = safeName(f.name);
      const size = f.data.byteLength;
      this.d.log?.(`[attach] uploading buffer size=${size} space=${Boolean(opts?.spaceId)}`);
      this.d.emit({ kind: "attachment", ...tag, id, name, size, state: "uploading" });
      const dir = join(this.d.tempDir(), "megabrain-attach", randomUUID());
      const tmpPath = join(dir, name);
      void mkdir(dir, { recursive: true })
        .then(() => writeFile(tmpPath, f.data))
        .then(() => this.d.files.upload(tmpPath, size, opts?.spaceId, uploadThread(opts)))
        .then(
          (uploaded) => {
            this.d.log?.(`[attach] upload ready size=${uploaded.size} space=${Boolean(opts?.spaceId)}`);
            this.d.emit({ kind: "attachment", ...tag, id, name, size: uploaded.size, state: "ready", path: uploaded.path });
          },
          (e: unknown) => {
            console.warn(`[attach] upload failed: ${e instanceof SpaceFilesError ? e.code : "failed"}: ${e instanceof Error ? e.message : String(e)}`);
            this.d.emit({ kind: "attachment", ...tag, id, name, size, state: "failed", error: e instanceof SpaceFilesError ? e.code : "failed" });
          },
        )
        .finally(() => rm(dir, { recursive: true, force: true }).catch(() => undefined));
    }
    return ids;
  }

  async download(path: string, spaceId?: string, maxBytes: number = MAX_DOWNLOAD): Promise<Uint8Array> {
    const key = cacheKeyFor(path, spaceId);
    const cached = this.cache.get(key);
    if (cached !== undefined) {
      if (cached.byteLength > maxBytes) throw new SpaceFilesError("too_large", "file is too large");
      return cached;
    }
    const url = await this.d.files.downloadUrl(path, spaceId);
    if (!/^https?:\/\//i.test(url)) throw new SpaceFilesError("failed", "unexpected download link");
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60_000)]);
    const res = await (this.d.fetch ?? fetch)(url, { signal });
    if (!res.ok) throw new SpaceFilesError("failed", `download failed (${res.status})`);
    const rawContentLen = res.headers.get("content-length");
    if (rawContentLen !== null && rawContentLen.trim() !== "") {
      const contentLen = Number(rawContentLen);
      if (Number.isFinite(contentLen) && contentLen > maxBytes) {
        await res.body?.cancel?.().catch(() => undefined);
        controller.abort();
        throw new SpaceFilesError("too_large", "file is too large");
      }
    }
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            controller.abort();
            throw new SpaceFilesError("too_large", "file is too large");
          }
          chunks.push(value);
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // lock already released
        }
      }
      let out: Uint8Array;
      if (chunks.length === 0) out = new Uint8Array(0);
      else if (chunks.length === 1) out = chunks[0]!;
      else {
        const merged = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        out = merged;
      }
      this.cache.set(key, out);
      return out;
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new SpaceFilesError("too_large", "file is too large");
    this.cache.set(key, buf);
    return buf;
  }

  /** Downloads to a temporary directory and opens with the default application — safe types only. */
  async open(path: string, spaceId?: string): Promise<void> {
    if (!canOpen(path)) throw new SpaceFilesError("unsupported", "this file type can only be saved");
    const data = await this.download(path, spaceId);
    const dir = join(this.d.tempDir(), "megabrain-files", randomUUID());
    await mkdir(dir, { recursive: true });
    const target = join(dir, safeName(fileName(path)));
    await writeFile(target, data);
    const err = await this.d.openPath(target);
    if (err) throw new SpaceFilesError("failed", err);
  }

  /** A read-only artifact preview. Never hand the original document to the renderer. */
  async readPreview(path: string, spaceId?: string): Promise<SpaceFilePreview> {
    const ext = extname(path).slice(1).toLowerCase();
    if (/^(png|jpe?g|webp|gif|bmp)$/.test(ext)) {
      const data = await this.download(path, spaceId, MAX_BINARY_PREVIEW);
      const mime = detectRasterImageMime(data) ?? (/^GIF8[79]a$/.test(Buffer.from(data.subarray(0, 6)).toString("latin1")) ? "image/gif" : null);
      if (!mime) {
        this.invalidateCache(path, spaceId);
        throw new SpaceFilesError("unsupported", "invalid image");
      }
      return { kind: "image", dataUrl: `data:${mime};base64,${Buffer.from(data).toString("base64")}` };
    }
    if (!isExtractableDocument(path) || !this.d.files.previewDocument) throw new SpaceFilesError("unsupported", "no inline preview");
    const data = await this.download(path, spaceId, MAX_BINARY_PREVIEW);
    const dir = await mkdtemp(join(this.d.tempDir(), "megabrain-preview-"));
    try {
      const target = join(dir, `preview.${ext}`);
      await writeFile(target, data, { mode: 0o600 });
      return { kind: "document", text: await this.d.files.previewDocument(target) };
    } catch (e) {
      this.invalidateCache(path, spaceId);
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * Loads extracted structural blocks (e.g., per-page PDF text) for anchored inline preview.
   * Prefers gateway `context.blocks` (`.derived/{path}.blocks.json`); if unavailable or not yet indexed,
   * falls back to in-memory per-page extraction inside the isolated executor without writing any disk cache.
   */
  async readBlocks(path: string, spaceId?: string, opts?: ContextBlocksReadOptions): Promise<ContextBlocksResponse> {
    const crossScope = Boolean(opts?.sourceScope && opts.sourceScope !== (spaceId ? `shared:${spaceId}` : undefined));
    if (this.d.files.readBlocks) {
      try {
        const remote = await this.d.files.readBlocks(path, spaceId, opts);
        if (remote.blocks.length > 0 || !isPdfPath(path) || crossScope) return remote;
      } catch (e) {
        const code = e instanceof SpaceFilesError ? e.code : "failed";
        if (crossScope || !isPdfPath(path) || (code !== "not_found" && code !== "unavailable" && code !== "unknown_type")) {
          throw e;
        }
      }
    }
    if (crossScope) {
      throw new SpaceFilesError("unavailable", "structured blocks for shared context are unavailable");
    }
    if (!isPdfPath(path)) {
      throw new SpaceFilesError("unsupported", "structured blocks are not available for this file type");
    }
    if (!this.d.files.extractPdfPages) {
      throw new SpaceFilesError("unavailable", "PDF page extractor is not available");
    }
    const data = await this.download(path, spaceId, MAX_BINARY_PREVIEW);
    const extracted = await this.d.files.extractPdfPages(data);
    return {
      path,
      mediaType: "application/pdf",
      totalPages: extracted.totalPages,
      blocks: extracted.pages.map((p, idx) => ({
        blockIndex: idx,
        parentId: `p${p.page}`,
        sectionPath: `Page ${p.page}`,
        text: p.text,
        anchor: { kind: "pdf" as const, page: p.page },
      })),
    };
  }

  /**
   * Loads tabular sheets/columns/rows (<= 500 rows/sheet) for inline `TablePreviewPane`.
   * Prefers gateway `context.table`; for same-scope files when gateway doesn't support `context.table`,
   * downloads in memory (<= 10 MiB, zero disk cache) and parses in `main`. Never falls back on cross-scope files.
   */
  async readTable(path: string, spaceId?: string, opts?: ContextBlocksReadOptions): Promise<ContextTableResponse> {
    if (!isTabularPath(path)) {
      throw new SpaceFilesError("unsupported", "table preview supports .xlsx, .csv, and .tsv files");
    }
    const crossScope = Boolean(opts?.sourceScope && opts.sourceScope !== (spaceId ? `shared:${spaceId}` : undefined));
    if (this.d.files.readTable) {
      try {
        return await this.d.files.readTable(path, spaceId, opts);
      } catch (e) {
        const code = e instanceof SpaceFilesError ? e.code : "failed";
        if (crossScope || (code !== "not_found" && code !== "unavailable" && code !== "unknown_type")) {
          throw e;
        }
      }
    }
    if (crossScope) {
      throw new SpaceFilesError("unavailable", "table preview for shared context is unavailable");
    }
    const data = await this.download(path, spaceId, MAX_BINARY_PREVIEW);
    try {
      if (this.d.files.parseTabular) {
        return await this.d.files.parseTabular(path, data);
      }
      return await parseTabularPreviewInMain(path, data);
    } catch (e) {
      this.invalidateCache(path, spaceId);
      if (e instanceof SpaceFilesError) throw e;
      throw new SpaceFilesError("invalid_tabular", "failed to parse tabular file");
    }
  }

  /** Downloads and decodes a Markdown file (`.md`) for in-app preview. */
  async readMarkdown(path: string, spaceId?: string): Promise<string> {
    if (!/\.md$/i.test(path)) throw new SpaceFilesError("unsupported", "only markdown files can be previewed");
    const data = await this.download(path, spaceId, MAX_PREVIEW);
    if (data.byteLength > MAX_PREVIEW) throw new SpaceFilesError("too_large", "file is too large");
    return new TextDecoder("utf-8").decode(data);
  }

  /** Downloads and decodes any supported text file (`.md`, `.json`, `.txt`, etc.). */
  async readText(path: string, spaceId?: string): Promise<string> {
    if (!isTextPreviewablePath(path)) throw new SpaceFilesError("unsupported", "file type cannot be previewed as text");
    const data = await this.download(path, spaceId, MAX_PREVIEW);
    if (data.byteLength > MAX_PREVIEW) throw new SpaceFilesError("too_large", "file is too large");
    const sample = data.subarray(0, Math.min(8192, data.byteLength));
    if (sample.includes(0)) {
      this.invalidateCache(path, spaceId);
      throw new SpaceFilesError("unsupported", "binary file cannot be previewed as text");
    }
    return new TextDecoder("utf-8").decode(data);
  }

  /** Writes an edited text file to the space (creates a new version) and invalidates cached bytes. */
  async writeText(path: string, content: string, spaceId?: string): Promise<SpaceFile> {
    if (!isTextPreviewablePath(path)) throw new SpaceFilesError("unsupported", "file type cannot be edited as text");
    if (Buffer.byteLength(content, "utf8") > MAX_PREVIEW) throw new SpaceFilesError("too_large", "file is too large");
    if (!this.d.files.write) throw new SpaceFilesError("unavailable", "file writing is not supported");
    this.invalidateCache(path, spaceId);
    try {
      return await this.d.files.write(path, content, mediaTypeForTextPath(path), spaceId);
    } finally {
      this.invalidateCache(path, spaceId);
    }
  }

  async saveShared(name: string, bytes: string): Promise<void> {
    const target = await this.d.pickSavePath(join(this.d.downloadsDir(), safeName(name)));
    if (target) await writeFile(target, Buffer.from(bytes, "base64"));
  }

  /** Saves to a user-selected location (defaults to "Downloads"). Returns false if the user cancelled. */
  async save(path: string, spaceId?: string): Promise<boolean> {
    const target = await this.d.pickSavePath(join(this.d.downloadsDir(), safeName(fileName(path))));
    if (!target) return false;
    await writeFile(target, await this.download(path, spaceId));
    return true;
  }

  /** Downloads HTML bytes for the isolated preview sandbox (up to 10 MB). */
  async downloadHtml(path: string, spaceId?: string): Promise<Uint8Array> {
    if (!isHtmlPath(path)) throw new SpaceFilesError("unsupported", "only html files can be previewed");
    return this.download(path, spaceId, PAGE_PREVIEW_MAX_BYTES);
  }

  /** Downloads and validates a `.report.json` verification report (up to 2 MB). */
  async readReport(path: string, spaceId?: string): Promise<PageVerificationReport> {
    if (!/\.json$/i.test(path)) throw new SpaceFilesError("unsupported", "only json reports can be read");
    const data = await this.download(path, spaceId, PAGE_REPORT_MAX_BYTES);
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder("utf-8").decode(data));
    } catch {
      throw new SpaceFilesError("invalid_report", "invalid report JSON");
    }
    const parsed = PageVerificationReport.safeParse(raw);
    if (!parsed.success) throw new SpaceFilesError("invalid_report", "invalid verification report");
    return parsed.data;
  }

  /** Downloads a raster progress thumbnail (PNG/JPEG/WebP, never SVG, <= 512 KB) and returns a `data:` URI. */
  async readThumbnail(path: string, spaceId?: string): Promise<string> {
    if (/\.svg$/i.test(path)) throw new SpaceFilesError("unsupported", "svg thumbnails are not allowed");
    const data = await this.download(path, spaceId, PAGE_THUMBNAIL_MAX_BYTES);
    const mime = detectRasterImageMime(data);
    if (!mime) throw new SpaceFilesError("unsupported", "only PNG, JPEG, or WebP thumbnails are supported");
    return `data:${mime};base64,${Buffer.from(data).toString("base64")}`;
  }

  /** Opens a temporary `.html` copy in the system browser only after explicit user confirmation. */
  async openHtmlInBrowser(path: string, confirmed: boolean, spaceId?: string): Promise<void> {
    if (confirmed !== true) throw new SpaceFilesError("confirmation_required", "explicit user confirmation is required");
    if (!isHtmlPath(path)) throw new SpaceFilesError("unsupported", "only html files can be opened in browser");
    const data = await this.downloadHtml(path, spaceId);
    const dir = join(this.d.tempDir(), "megabrain-pages", randomUUID());
    await mkdir(dir, { recursive: true });
    const rawSafe = safeName(fileName(path));
    const targetName = isHtmlPath(rawSafe) ? rawSafe : `${rawSafe}.html`;
    const target = join(dir, targetName);
    await writeFile(target, data);
    const err = await this.d.openPath(target);
    if (err) throw new SpaceFilesError("failed", err);
  }

  /** Downloads a `.docx` (<= 10 MiB), enforces ZIP-bomb guards in the isolated executor, and returns `DocBlueprint` v1. */
  async readDocx(path: string, spaceId?: string): Promise<DocxReadResult> {
    if (!isDocxPath(path)) throw new SpaceFilesError("unsupported", "only docx files can be read");
    const data = await this.download(path, spaceId, DOCX_MAX_BYTES);
    const sha256 = createHash("sha256").update(data).digest("hex");
    try {
      const parsed = this.d.files.parseDocx ? await this.d.files.parseDocx(data) : await parseDocx(data);
      return {
        blueprint: parsed.blueprint,
        sha256,
        fidelity: parsed.fidelity,
        warnings: parsed.warnings,
        wordCount: parsed.wordCount,
        sectionsCount: parsed.sectionsCount,
        estimatedPages: parsed.estimatedPages,
        size: parsed.size,
      };
    } catch (e) {
      this.invalidateCache(path, spaceId);
      throw mapDocxKitError(e);
    }
  }

  /** Compiles a `DocBlueprint` v1 in the isolated executor (<= 10 MiB) and writes bytes with optional `expectedSha256`. */
  async writeDocx(path: string, blueprint: DocBlueprint, expectedSha256?: string, spaceId?: string): Promise<DocxWriteResult> {
    if (!isDocxPath(path)) throw new SpaceFilesError("unsupported", "only docx files can be written");
    if (!this.d.files.write) throw new SpaceFilesError("unavailable", "file writing is not supported");
    let compiled;
    try {
      compiled = this.d.files.compileDocx ? await this.d.files.compileDocx(blueprint) : await compileDocx(blueprint);
    } catch (e) {
      throw mapDocxKitError(e);
    }
    const base64 = Buffer.from(compiled.bytes).toString("base64");
    this.invalidateCache(path, spaceId);
    let file: SpaceFile;
    try {
      file = await this.d.files.write(path, base64, DOCX_MIME, spaceId, {
        encoding: "base64",
        ...(expectedSha256 ? { expectedSha256 } : {}),
      });
    } finally {
      this.invalidateCache(path, spaceId);
    }
    return {
      file,
      sha256: file.sha256 ?? compiled.sha256,
      wordCount: compiled.wordCount,
      sectionsCount: compiled.sectionsCount,
      estimatedPages: compiled.estimatedPages,
    };
  }

  /** Creates a new `docs/<safe-slug>.docx` from a starter template, compiles in the isolated executor, and writes to space. */
  async createDocx(opts: { name: string; title?: string; template?: DocTemplateId; spaceId?: string }): Promise<DocxCreateResult> {
    if (!this.d.files.write) throw new SpaceFilesError("unavailable", "file writing is not supported");
    const baseSlug = toSafeDocxSlug(opts.name);
    let path = `docs/${baseSlug}.docx`;
    if (this.d.files.list) {
      try {
        const existing = new Set((await this.d.files.list("docs/", opts.spaceId)).map((f) => f.path.toLowerCase()));
        if (existing.has(path.toLowerCase())) {
          for (let n = 2; n <= 999; n++) {
            const candidate = `docs/${baseSlug}-${n}.docx`;
            if (!existing.has(candidate.toLowerCase())) {
              path = candidate;
              break;
            }
          }
        }
      } catch {
        // Best-effort collision check; write proceeds with baseSlug if listing fails.
      }
    }
    const displayTitle = opts.title?.trim() || opts.name.replace(/\.docx$/i, "").trim() || undefined;
    const blueprint = createBlueprintFromTemplate(opts.template ?? "blank", displayTitle, this.d.tr);
    let compiled;
    try {
      compiled = this.d.files.compileDocx ? await this.d.files.compileDocx(blueprint) : await compileDocx(blueprint);
    } catch (e) {
      throw mapDocxKitError(e);
    }
    const base64 = Buffer.from(compiled.bytes).toString("base64");
    this.invalidateCache(path, opts.spaceId);
    let file: SpaceFile;
    try {
      file = await this.d.files.write(path, base64, DOCX_MIME, opts.spaceId, { encoding: "base64" });
    } finally {
      this.invalidateCache(path, opts.spaceId);
    }
    return {
      file,
      blueprint,
      sha256: file.sha256 ?? compiled.sha256,
      wordCount: compiled.wordCount,
      sectionsCount: compiled.sectionsCount,
      estimatedPages: compiled.estimatedPages,
    };
  }
}

function mapDocxKitError(e: unknown): SpaceFilesError {
  if (e instanceof SpaceFilesError) return e;
  if (e instanceof DocxKitError) {
    if (e.code === "DOC_TOO_LARGE") return new SpaceFilesError("too_large", e.message);
    if (e.code === "INVALID_BLUEPRINT") return new SpaceFilesError("invalid_args", e.message);
    return new SpaceFilesError("invalid_docx", e.message);
  }
  return new SpaceFilesError("invalid_docx", e instanceof Error ? e.message : "invalid docx");
}

const CYR_MAP: Readonly<Record<string, string>> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f",
  х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

/** Normalizes any user-entered document name into a safe slug for `docs/<slug>.docx`. */
export function toSafeDocxSlug(raw: string): string {
  const withoutExt = raw.trim().replace(/\.docx$/i, "");
  let translit = "";
  for (const ch of withoutExt.toLowerCase()) {
    translit += CYR_MAP[ch] ?? ch;
  }
  const slug = translit
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 80);
  return slug || "document";
}

/** Magic-byte signature check for raster images (PNG, JPEG, WebP, BMP). Rejects SVG and arbitrary data. */
export function detectRasterImageMime(data: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | "image/bmp" | null {
  if (
    data.byteLength >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return "image/png";
  }
  if (data.byteLength >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    data.byteLength >= 12 &&
    data[0] === 0x52 &&
    data[1] === 0x49 &&
    data[2] === 0x46 &&
    data[3] === 0x46 &&
    data[8] === 0x57 &&
    data[9] === 0x45 &&
    data[10] === 0x42 &&
    data[11] === 0x50
  ) {
    return "image/webp";
  }
  if (
    data.byteLength >= 2 &&
    data[0] === 0x42 &&
    data[1] === 0x4d
  ) {
    return "image/bmp";
  }
  return null;
}

/** MIME type derived from the text file extension. */
function mediaTypeForTextPath(path: string): string {
  switch (extname(path).toLowerCase()) {
    case ".md":
    case ".markdown":
      return "text/markdown; charset=utf-8";
    case ".json":
    case ".jsonl":
      return "application/json; charset=utf-8";
    case ".yaml":
    case ".yml":
      return "application/yaml; charset=utf-8";
    case ".xml":
      return "application/xml; charset=utf-8";
    case ".html":
    case ".htm":
      return "text/html; charset=utf-8";
    case ".css":
    case ".scss":
      return "text/css; charset=utf-8";
    case ".csv":
      return "text/csv; charset=utf-8";
    default:
      return "text/plain; charset=utf-8";
  }
}

/** Filename stripped of path separators and control characters. */
export function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are intentionally stripped from the filename
  const n = name.replace(/[\\/\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "_");
  return n.slice(0, 200) || "file";
}
