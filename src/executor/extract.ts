/**
 * Document text extraction in the executor process (task 8.7): PDF, DOCX, XLSX, and text formats.
 * Documents are untrusted data: parsing runs only here, without a token or network access; timeout is enforced by the caller.
 */
import { extname } from "node:path";

export const TEXT_EXT = new Set([
  "txt",
  "md",
  "csv",
  "tsv",
  "json",
  "xml",
  "html",
  "htm",
  "log",
  "yaml",
  "yml",
  "ini",
  "cfg",
  "conf",
  "rtf",
  "sql",
  "ts",
  "js",
  "py",
  "java",
  "cs",
  "go",
  "rs",
  "rb",
  "php",
  "sh",
  "bat",
  "ps1",
  "css",
  "scss",
  "tex",
  "srt",
  "vtt",
]);
export const DOC_EXT = new Set(["pdf", "docx", "xlsx"]);

export class UnsupportedFormatError extends Error {}

export const extOf = (p: string) => extname(p).slice(1).toLowerCase();

/** Whether the buffer is binary: leading NUL bytes indicate a non-text file. */
export function looksBinary(head: Buffer): boolean {
  const n = Math.min(head.length, 8192);
  for (let i = 0; i < n; i += 1) if (head[i] === 0) return true;
  return false;
}

export interface ExtractedPdfPage {
  readonly page: number;
  readonly text: string;
}

export interface ExtractedPdfPages {
  readonly pages: readonly ExtractedPdfPage[];
  readonly totalPages: number;
}

/**
 * Extracts per-page text from a PDF buffer in memory (`mergePages: false`).
 * Never writes temporary files to disk; intended for anchored PDF preview and indexing.
 */
export async function extractPdfPages(data: Buffer | Uint8Array): Promise<ExtractedPdfPages> {
  const { extractText: pdfText, getDocumentProxy } = await import("unpdf");
  const bytes = data instanceof Uint8Array ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
  const doc = await getDocumentProxy(bytes);
  const res = await pdfText(doc, { mergePages: false });
  const rawPages = Array.isArray(res.text) ? res.text : [String(res.text ?? "")];
  const pages: ExtractedPdfPage[] = rawPages.map((t, idx) => ({
    page: idx + 1,
    text: String(t ?? ""),
  }));
  const totalPages = typeof res.totalPages === "number" && res.totalPages > 0 ? res.totalPages : Math.max(1, pages.length);
  return { pages, totalPages };
}

let parseInvocations = 0;

/** Total number of actual document parser executions since process start or last reset (test/telemetry hook). */
export function getExtractParseCount(): number {
  return parseInvocations;
}

export function resetExtractParseCount(): void {
  parseInvocations = 0;
}

interface ExtractCacheEntry {
  readonly key: string;
  readonly expiresAt: number;
  readonly value: { readonly text: string; readonly mediaType: string };
}

const EXTRACT_CACHE_MAX_ENTRIES = 2;
const EXTRACT_CACHE_TTL_MS = 60_000;
const extractCache = new Map<string, ExtractCacheEntry>();

export function clearExtractCache(): void {
  extractCache.clear();
}

/**
 * Cached wrapper around `extractText` keyed by `(realPath, mtimeMs, size)` with 2-entry / 60s TTL.
 * Eliminates repeated re-parsing when sequential `fs.read` offset slices read the same document.
 */
export async function extractTextCached(
  realPath: string,
  meta: { readonly mtimeMs: number; readonly size: number },
  data: Buffer,
  now: number = Date.now(),
): Promise<{ text: string; mediaType: string }> {
  const key = `${realPath}\0${meta.mtimeMs}\0${meta.size}`;
  const hit = extractCache.get(key);
  if (hit && hit.expiresAt > now) {
    // Refresh recency (LRU order).
    extractCache.delete(key);
    extractCache.set(key, hit);
    return { text: hit.value.text, mediaType: hit.value.mediaType };
  }
  if (hit) extractCache.delete(key);

  const extracted = await extractText(realPath, data);
  extractCache.set(key, { key, expiresAt: now + EXTRACT_CACHE_TTL_MS, value: extracted });
  while (extractCache.size > EXTRACT_CACHE_MAX_ENTRIES) {
    const oldestKey = extractCache.keys().next().value as string | undefined;
    if (oldestKey === undefined) break;
    extractCache.delete(oldestKey);
  }
  return extracted;
}

export async function extractText(path: string, data: Buffer): Promise<{ text: string; mediaType: string }> {
  parseInvocations += 1;
  const ext = extOf(path);
  if (ext === "pdf") {
    const { pages } = await extractPdfPages(data);
    return { text: pages.map((p) => p.text).join("\n"), mediaType: "application/pdf" };
  }
  if (ext === "docx") {
    const mammoth = await import("mammoth");
    const r = await (mammoth.default ?? mammoth).extractRawText({ buffer: data });
    return { text: r.value, mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
  }
  if (ext === "xlsx") {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(data as unknown as ArrayBuffer);
    const out: string[] = [];
    wb.eachSheet((ws) => {
      out.push(`# ${ws.name}`);
      ws.eachRow((row) => {
        const cells = (row.values as unknown[])
          .slice(1)
          .map((v) =>
            v === null || v === undefined
              ? ""
              : typeof v === "object" && v !== null && "result" in v
                ? String((v as { result: unknown }).result)
                : typeof v === "object" && v !== null && "text" in v
                  ? String((v as { text: unknown }).text)
                  : String(v),
          );
        out.push(cells.join("\t"));
      });
    });
    return { text: out.join("\n"), mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
  }
  if (TEXT_EXT.has(ext) || ext === "" || !looksBinary(data)) {
    if (looksBinary(data)) throw new UnsupportedFormatError("binary file");
    return { text: data.toString("utf8"), mediaType: "text/plain" };
  }
  throw new UnsupportedFormatError(`format .${ext} is not supported; use fs.upload to send the whole file`);
}
