/** Maximum `.docx` file size accepted for read and compile (10 MiB). */
export const DOCX_MAX_BYTES = 10 * 1024 * 1024;
/** Maximum total uncompressed ZIP bytes allowed during `.docx` parsing (40 MiB). */
export const DOCX_MAX_UNCOMPRESSED_BYTES = 40 * 1024 * 1024;
/** Maximum number of ZIP entries allowed inside a `.docx` archive. */
export const DOCX_MAX_ZIP_ENTRIES = 500;
/** Maximum uncompressed-to-compressed ratio for entries larger than 64 KiB. */
export const DOCX_MAX_COMPRESSION_RATIO = 100;
/** Threshold above which compression ratio guard applies (64 KiB). */
export const DOCX_RATIO_CHECK_MIN_BYTES = 64 * 1024;
/** Maximum decoded size of a single embedded raster image (2 MiB). */
export const DOCX_MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** Canonical OOXML MIME type for `.docx` files. */
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

/** Validates that a link uses only `http:`, `https:`, or `mailto:`. */
export function isSafeDocLink(url: string): boolean {
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > 4096) return false;
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

/** Returns a trimmed safe link or `undefined` if the scheme is disallowed. */
export function sanitizeDocLink(url: string | undefined): string | undefined {
  if (typeof url !== "string") return undefined;
  const trimmed = url.trim();
  return isSafeDocLink(trimmed) ? trimmed : undefined;
}

/** Validates a safe raster data URI (`png`, `jpeg`, `webp` only; never SVG; decoded size <= 2 MiB). */
export function isSafeDocxRasterDataUri(uri: string): boolean {
  const match = RASTER_DATA_URI_RE.exec(uri);
  if (!match?.[2]) return false;
  const b64 = match[2];
  if (b64.length % 4 !== 0) return false;
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const decodedBytes = Math.floor((b64.length * 3) / 4) - padding;
  return decodedBytes > 0 && decodedBytes <= DOCX_MAX_IMAGE_BYTES;
}

/** Magic-byte signature detection for PNG, JPEG, and WebP. Rejects SVG and arbitrary data. */
export function detectRasterImageMime(data: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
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
  return null;
}

/** Checks that a ZIP entry path has no traversal (`..`, `.`), leading slash, backslash, drive letter, or control chars. */
export function isSafeZipEntryPath(entryName: string): boolean {
  if (!entryName || entryName.length > 1024) return false;
  // eslint-disable-next-line no-control-regex -- explicitly reject NUL and control characters in ZIP entry names
  if (/[\u0000-\u001f\u007f\\]/.test(entryName)) return false;
  if (entryName.startsWith("/") || /^[a-zA-Z]:/.test(entryName)) return false;
  const segments = entryName.split("/");
  return !segments.some((s) => s === ".." || s === ".");
}
