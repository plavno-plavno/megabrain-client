import { randomUUID } from "node:crypto";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { fileName, isTextPreviewablePath, type SpaceFile } from "../shared/space-files.js";
import type { UiEvent } from "../shared/ui.js";
import { SpaceFilesError, type SpaceFiles } from "./space-files.js";

/** Вложений в одной реплике — не больше, чем принимает шлюз. */
export const MAX_ATTACHMENTS = 10;
/** Предел скачивания файла пространства, байт. */
const MAX_DOWNLOAD = 200 * 1024 * 1024;
/** Предел предпросмотра Markdown-файла в интерфейсе, байт. */
const MAX_PREVIEW = 2 * 1024 * 1024;
/**
 * Что можно открыть системной программой сразу после скачивания. Исполняемые и скриптовые файлы (их может
 * сохранить агент) только сохраняются: открытие запустило бы их.
 */
const OPENABLE = /\.(pdf|txt|md|csv|json|xml|html?|docx?|xlsx?|pptx?|odt|ods|odp|rtf|png|jpe?g|gif|webp|svg)$/i;

export const canOpen = (path: string): boolean => OPENABLE.test(path);

export interface SpaceActionsDeps {
  readonly files: Pick<SpaceFiles, "upload" | "downloadUrl"> & Partial<Pick<SpaceFiles, "write">>;
  readonly emit: (e: UiEvent) => void;
  /** Каталог для открываемых файлов (временный). */
  readonly tempDir: () => string;
  /** Папка «Загрузки» пользователя — путь по умолчанию в диалоге сохранения. */
  readonly downloadsDir: () => string;
  readonly pickFiles: () => Promise<string[]>;
  readonly pickSavePath: (defaultPath: string) => Promise<string | undefined>;
  readonly openPath: (path: string) => Promise<string>;
  readonly fetch?: typeof fetch;
  readonly log?: (msg: string) => void;
}

/** Действия пользователя с файлами пространства: приложить, открыть, сохранить. */
export class SpaceActions {
  constructor(private readonly d: SpaceActionsDeps) {}

  /** Файлы из системного диалога выбора. Возвращает идентификаторы вложений; ход загрузки — событиями `attachment`. */
  async attachPicked(opts?: { spaceId?: string; streamKey?: string }): Promise<string[]> {
    return this.attachPaths(await this.d.pickFiles(), opts);
  }

  /** Загрузка каждого файла в `inbox/`: состояние вложения приходит событиями, ошибка одного не мешает другим. */
  async attachPaths(paths: readonly string[], opts?: { spaceId?: string; streamKey?: string }): Promise<string[]> {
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
      void this.d.files.upload(p, size, opts?.spaceId).then(
        (f) => {
          this.d.log?.(`[attach] upload ready size=${f.size} space=${Boolean(opts?.spaceId)}`);
          this.d.emit({ kind: "attachment", ...tag, id, name, size: f.size, state: "ready", path: f.path });
        },
        (e: unknown) => {
          // В журнал — только код и сообщение сервера или исполнителя: ни пути, ни содержимого файла.
          console.warn(`[attach] upload failed: ${e instanceof SpaceFilesError ? e.code : "failed"}: ${e instanceof Error ? e.message : String(e)}`);
          this.d.emit({ kind: "attachment", ...tag, id, name, size, state: "failed", error: e instanceof SpaceFilesError ? e.code : "failed" });
        },
      );
    }
    return ids;
  }

  /** Загрузка вложений из памяти (скриншот/файл из буфера обмена или перетаскивания без пути на диске). */
  async attachBuffers(
    files: readonly { name: string; data: Uint8Array }[],
    opts?: { spaceId?: string; streamKey?: string },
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
        .then(() => this.d.files.upload(tmpPath, size, opts?.spaceId))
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

  private async download(path: string, spaceId?: string): Promise<Uint8Array> {
    const url = await this.d.files.downloadUrl(path, spaceId);
    if (!/^https?:\/\//i.test(url)) throw new SpaceFilesError("failed", "unexpected download link");
    const res = await (this.d.fetch ?? fetch)(url, { signal: AbortSignal.timeout(5 * 60_000) });
    if (!res.ok) throw new SpaceFilesError("failed", `download failed (${res.status})`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > MAX_DOWNLOAD) throw new SpaceFilesError("too_large", "file is too large");
    return buf;
  }

  /** Скачать во временный каталог и открыть программой по умолчанию — только для безопасных типов. */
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

  /** Скачать и декодировать Markdown-файл (`.md`) для предпросмотра в интерфейсе. */
  async readMarkdown(path: string, spaceId?: string): Promise<string> {
    if (!/\.md$/i.test(path)) throw new SpaceFilesError("unsupported", "only markdown files can be previewed");
    const data = await this.download(path, spaceId);
    if (data.byteLength > MAX_PREVIEW) throw new SpaceFilesError("too_large", "file is too large");
    return new TextDecoder("utf-8").decode(data);
  }

  /** Скачать и декодировать любой поддерживаемый текстовый файл (`.md`, `.json`, `.txt`, и др.). */
  async readText(path: string, spaceId?: string): Promise<string> {
    if (!isTextPreviewablePath(path)) throw new SpaceFilesError("unsupported", "file type cannot be previewed as text");
    const data = await this.download(path, spaceId);
    if (data.byteLength > MAX_PREVIEW) throw new SpaceFilesError("too_large", "file is too large");
    const sample = data.subarray(0, Math.min(8192, data.byteLength));
    if (sample.includes(0)) throw new SpaceFilesError("unsupported", "binary file cannot be previewed as text");
    return new TextDecoder("utf-8").decode(data);
  }

  /** Записать отредактированный текстовый файл в пространство (создаёт новую версию). */
  async writeText(path: string, content: string, spaceId?: string): Promise<SpaceFile> {
    if (!isTextPreviewablePath(path)) throw new SpaceFilesError("unsupported", "file type cannot be edited as text");
    if (Buffer.byteLength(content, "utf8") > MAX_PREVIEW) throw new SpaceFilesError("too_large", "file is too large");
    if (!this.d.files.write) throw new SpaceFilesError("unavailable", "file writing is not supported");
    return this.d.files.write(path, content, mediaTypeForTextPath(path), spaceId);
  }

  /** Сохранить туда, куда укажет пользователь (по умолчанию — «Загрузки»). false — пользователь отменил. */
  async save(path: string, spaceId?: string): Promise<boolean> {
    const target = await this.d.pickSavePath(join(this.d.downloadsDir(), safeName(fileName(path))));
    if (!target) return false;
    await writeFile(target, await this.download(path, spaceId));
    return true;
  }
}

/** MIME-тип по расширению текстового файла. */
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

/** Имя файла без разделителей пути и управляющих символов. */
export function safeName(name: string): string {
  // eslint-disable-next-line no-control-regex -- управляющие символы убираются из имени намеренно
  const n = name.replace(/[\\/\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "_");
  return n.slice(0, 200) || "file";
}
