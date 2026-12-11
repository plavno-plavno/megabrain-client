/**
 * Path canonicalization and validation (spec `local-access-security`, "Client-side path validation"; design, decision 7).
 * A file is addressed by an (opened folder, relative path) pair. The path is resolved via `realpath` (symlinks, `..`)
 * and accepted only if the result lies within an opened folder — on a path-component boundary,
 * not a string prefix. Then the denylist is checked. Errors do not reveal whether a path exists outside opened folders.
 */
import { constants, type Stats } from "node:fs";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep, win32 } from "node:path";
import { denyCategory, type DenyContext } from "./deny-list.js";

export interface OpenRoot {
  readonly id: string;
  /** User-selected path. */
  readonly path: string;
}

export type PathErrorCode = "outside_roots" | "denied_by_policy" | "not_found" | "root_unavailable";

export class PathError extends Error {
  constructor(
    readonly code: PathErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ResolvedPath {
  readonly root: OpenRoot;
  /** Canonical path of the opened folder. */
  readonly rootReal: string;
  /** Canonical path of the entry. */
  readonly real: string;
  /** Path relative to its opened folder using `/` separators — for responses and logging. */
  readonly rel: string;
  readonly stats: Stats;
}

const OUTSIDE = () => new PathError("outside_roots", "path is outside the opened folders");

/** Whether `child` is inside `parent` on a path-component boundary; case-insensitive on Windows and macOS. */
export function isInside(parent: string, child: string, platform: NodeJS.Platform = process.platform): boolean {
  const fold = platform === "win32" || platform === "darwin" ? (s: string) => s.toLowerCase() : (s: string) => s;
  const r = (platform === "win32" ? win32 : posix).relative(fold(parent), fold(child));
  return r === "" || (!r.startsWith("..") && !(platform === "win32" ? win32 : posix).isAbsolute(r));
}

/** Syntactic validation of a relative path before accessing the filesystem. */
function checkRelSyntax(rel: string, platform: NodeJS.Platform): void {
  if (rel.includes("\0")) throw OUTSIDE();
  if (isAbsolute(rel) || posix.isAbsolute(rel) || win32.isAbsolute(rel)) throw OUTSIDE();
  if (platform === "win32") {
    // NTFS alternate data streams (`file:stream`), UNC paths, and device paths outside opened folders are rejected.
    if (rel.includes(":") || rel.startsWith("\\\\") || rel.startsWith("//")) throw OUTSIDE();
    if (/(^|[\\/])(con|prn|aux|nul|com\d|lpt\d)(\.[^\\/]*)?($|[\\/])/i.test(rel)) throw OUTSIDE();
  }
}

export interface ResolveOptions {
  readonly deny: DenyContext;
  /** For race-condition testing: invoked between validation and opening the file. */
  readonly betweenCheckAndOpen?: () => Promise<void>;
}

/** Canonical paths of opened folders; an inaccessible folder is marked rather than failing the check. */
export async function canonicalRoots(roots: readonly OpenRoot[]): Promise<Map<string, { root: OpenRoot; real: string | null }>> {
  const m = new Map<string, { root: OpenRoot; real: string | null }>();
  for (const r of roots) m.set(r.id, { root: r, real: await realpath(r.path).catch(() => null) });
  return m;
}

export async function resolveInRoots(roots: readonly OpenRoot[], rootId: string, rel: string, o: ResolveOptions): Promise<ResolvedPath> {
  const platform = o.deny.platform;
  checkRelSyntax(rel, platform);
  const all = await canonicalRoots(roots);
  const entry = all.get(rootId);
  if (!entry) throw OUTSIDE();
  if (!entry.real) throw new PathError("root_unavailable", "the opened folder is not available");
  const rootReal = entry.real;
  const lexical = resolve(rootReal, rel);
  // `..` escaping the folder is rejected before touching the filesystem: path existence is not disclosed.
  if (!isInside(rootReal, lexical, platform)) throw OUTSIDE();
  let real: string;
  try {
    real = await realpath(lexical);
  } catch {
    throw new PathError("not_found", "file not found");
  }
  // A symlink is allowed only if it resolves inside one of the opened folders.
  const inside = [...all.values()].some((r) => r.real !== null && isInside(r.real, real, platform));
  if (!inside) throw OUTSIDE();
  if (denyCategory(real, o.deny) || denyCategory(lexical, o.deny)) throw new PathError("denied_by_policy", "access to this location is not allowed");
  const stats = await stat(real);
  const relOut = relative(rootReal, real).split(sep).join("/");
  return { root: entry.root, rootReal, real, rel: isInside(rootReal, real, platform) ? relOut : rel, stats };
}

/**
 * Open a verified file for reading so symlink swapping between check and read fails
 * (task 7.3): opens the canonical path without following a symlink in the final component, then
 * verifies the descriptor against the checked target (device and inode) and re-canonicalizes the path.
 */
export async function openVerified(r: ResolvedPath, o: ResolveOptions): Promise<FileHandle> {
  await o.betweenCheckAndOpen?.();
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let fh: FileHandle;
  try {
    fh = await open(r.real, flags);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw code === "ELOOP" ? OUTSIDE() : new PathError("not_found", "file not found");
  }
  try {
    const st = await fh.stat();
    const again = await realpath(r.real).catch(() => null);
    if (st.ino !== r.stats.ino || st.dev !== r.stats.dev || again !== r.real) throw OUTSIDE();
    return fh;
  } catch (e) {
    await fh.close();
    throw e instanceof PathError ? e : OUTSIDE();
  }
}
