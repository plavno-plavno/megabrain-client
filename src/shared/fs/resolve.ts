/**
 * Канонизация и проверка пути (спека `local-access-security`, «Проверка пути на клиенте»; design, решение 7).
 * Файл адресуется парой «открытая папка + относительный путь». Путь раскрывается `realpath` (ссылки, `..`)
 * и принимается, только если итог лежит внутри какой-либо открытой папки — по границе компонента пути,
 * а не по префиксу строки. Затем — закрытый список. Ошибки не раскрывают, существует ли путь вне папок.
 */
import { constants, type Stats } from "node:fs";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { isAbsolute, posix, relative, resolve, sep, win32 } from "node:path";
import { denyCategory, type DenyContext } from "./deny-list.js";

export interface OpenRoot {
  readonly id: string;
  /** Путь, выбранный пользователем. */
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
  /** Канонический путь открытой папки. */
  readonly rootReal: string;
  /** Канонический путь объекта. */
  readonly real: string;
  /** Путь относительно своей открытой папки, через `/` — для ответа и журнала. */
  readonly rel: string;
  readonly stats: Stats;
}

const OUTSIDE = () => new PathError("outside_roots", "path is outside the opened folders");

/** Внутри ли `child` папки `parent` — по границе компонента; регистр не учитывается в Windows и macOS. */
export function isInside(parent: string, child: string, platform: NodeJS.Platform = process.platform): boolean {
  const fold = platform === "win32" || platform === "darwin" ? (s: string) => s.toLowerCase() : (s: string) => s;
  const r = (platform === "win32" ? win32 : posix).relative(fold(parent), fold(child));
  return r === "" || (!r.startsWith("..") && !(platform === "win32" ? win32 : posix).isAbsolute(r));
}

/** Синтаксическая проверка относительного пути до обращения к файловой системе. */
function checkRelSyntax(rel: string, platform: NodeJS.Platform): void {
  if (rel.includes("\0")) throw OUTSIDE();
  if (isAbsolute(rel) || posix.isAbsolute(rel) || win32.isAbsolute(rel)) throw OUTSIDE();
  if (platform === "win32") {
    // Альтернативные потоки NTFS (`файл:поток`), UNC и пути устройств вне открытых папок не принимаются.
    if (rel.includes(":") || rel.startsWith("\\\\") || rel.startsWith("//")) throw OUTSIDE();
    if (/(^|[\\/])(con|prn|aux|nul|com\d|lpt\d)(\.[^\\/]*)?($|[\\/])/i.test(rel)) throw OUTSIDE();
  }
}

export interface ResolveOptions {
  readonly deny: DenyContext;
  /** Для теста гонки: вызывается между проверкой и открытием файла. */
  readonly betweenCheckAndOpen?: () => Promise<void>;
}

/** Канонические пути открытых папок; недоступная папка помечается, а не роняет проверку. */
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
  // `..` за пределы папки отклоняется до обращения к файловой системе: существование пути не раскрывается.
  if (!isInside(rootReal, lexical, platform)) throw OUTSIDE();
  let real: string;
  try {
    real = await realpath(lexical);
  } catch {
    throw new PathError("not_found", "file not found");
  }
  // Ссылка допустима, только если ведёт внутрь какой-либо открытой папки.
  const inside = [...all.values()].some((r) => r.real !== null && isInside(r.real, real, platform));
  if (!inside) throw OUTSIDE();
  if (denyCategory(real, o.deny) || denyCategory(lexical, o.deny)) throw new PathError("denied_by_policy", "access to this location is not allowed");
  const stats = await stat(real);
  const relOut = relative(rootReal, real).split(sep).join("/");
  return { root: entry.root, rootReal, real, rel: isInside(rootReal, real, platform) ? relOut : rel, stats };
}

/**
 * Открыть проверенный файл для чтения так, чтобы подмена ссылки между проверкой и чтением не сработала
 * (задача 7.3): открывается канонический путь без следования ссылке в последнем компоненте, затем
 * дескриптор сверяется с проверенным объектом (устройство и inode), а путь — повторной канонизацией.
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
