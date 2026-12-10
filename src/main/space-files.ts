import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { ExecutorResponse, RunRequest } from "../shared/executor-protocol.js";
import { FilesReply, type SpaceFile } from "../shared/space-files.js";

/** Ошибка файловой операции для интерфейса: код и сообщение. */
export class SpaceFilesError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SpaceFilesError";
  }
}

export interface SpaceFilesOptions {
  /** Отправить сообщение в шлюз; false — нет связи. */
  readonly send: (m: Record<string, unknown>) => boolean;
  /** Исполнитель: загрузка и извлечение текста идут в нём, как у `fs.upload` и `fs.read`. */
  readonly executor: { request(m: Omit<RunRequest, "id">): Promise<ExecutorResponse> };
  /** Разрешённые политикой устройства типы файлов. */
  readonly uploadFileTypes: () => readonly string[] | undefined;
  readonly timeoutMs?: number;
}

/** Форматы, из которых извлекается текст для агента. */
const EXTRACT = /\.(pdf|docx|xlsx)$/i;
/** Предел извлечённого текста, символов (столько же принимает шлюз). */
const MAX_TEXT = 2_000_000;
const ROOT_ID = "attach";

type Pending = { resolve: (r: FilesReply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

/**
 * Файлы пространства владельца через шлюз (спека `conversation`, «Файлы и вложения»): список, загрузка файла,
 * выбранного пользователем, и временная ссылка на скачивание. Сам файл читает исполнитель, main видит только путь.
 */
export class SpaceFiles {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly o: SpaceFilesOptions) {}

  /** Сообщение шлюза: ответ `files.*` на ожидающий запрос. true — сообщение обработано. */
  onRaw(raw: unknown): boolean {
    const type = (raw as { type?: unknown } | null)?.type;
    if (typeof type !== "string" || !type.startsWith("files.")) return false;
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

  /** `error` шлюза со ссылкой на ожидающий запрос. true — ошибка относится к файлам. */
  onError(e: { code: string; message: string; ref?: string }): boolean {
    const p = e.ref ? this.pending.get(e.ref) : undefined;
    if (!p || !e.ref) return false;
    this.pending.delete(e.ref);
    clearTimeout(p.timer);
    p.reject(new SpaceFilesError(e.code, e.message));
    return true;
  }

  /** Связь потеряна или сессия закончилась: ожидающие запросы завершаются ошибкой. */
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

  /** Записать текстовый файл пространства (создаёт новую версию). */
  async write(path: string, content: string, mediaType?: string, spaceId?: string): Promise<SpaceFile> {
    return (
      await this.request(
        { type: "files.write", path, content, ...(mediaType ? { mediaType } : {}), ...(spaceId ? { spaceId } : {}) },
        "files.written",
      )
    ).file;
  }

  /** Удалить файл пространства; прежние версии остаются на сервере. */
  async delete(path: string, spaceId?: string): Promise<void> {
    await this.request({ type: "files.delete", path, ...(spaceId ? { spaceId } : {}) }, "files.deleted");
  }

  async downloadUrl(path: string, spaceId?: string): Promise<string> {
    return (await this.request({ type: "files.download", path, ...(spaceId ? { spaceId } : {}) }, "files.download.ready")).url;
  }

  /**
   * Загрузка файла, выбранного пользователем (диалог выбора или перетаскивание): ссылка от шлюза, отправка
   * исполнителем с проверкой закрытого списка, типа и сигнатуры, текст документа, подтверждение размера и хэша.
   */
  async upload(absPath: string, size: number, spaceId?: string): Promise<SpaceFile> {
    const resolvedPath = await realpath(absPath).catch(() => absPath);
    const roots = [{ id: ROOT_ID, path: dirname(resolvedPath) }];
    const name = basename(absPath);
    const execPath = basename(resolvedPath);
    const types = this.o.uploadFileTypes();
    const ready = await this.request({ type: "files.upload", name, size, ...(spaceId ? { spaceId } : {}) }, "files.upload.ready");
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
    const text = EXTRACT.test(name) ? await this.extract(roots, execPath) : undefined;
    const done = await this.request(
      { type: "files.upload.confirm", uploadId: ready.uploadId, size: sent, sha256, ...(text ? { text } : {}), ...(spaceId ? { spaceId } : {}) },
      "files.uploaded",
    );
    return done.file;
  }

  /** Текст PDF, DOCX, XLSX — в исполнителе, частями `fs.read`; сбой извлечения не мешает загрузке. */
  private async extract(roots: RunRequest["roots"], name: string): Promise<string | undefined> {
    let text = "";
    for (let offset = 0; text.length < MAX_TEXT;) {
      const r = await this.o.executor.request({ kind: "run", tool: "fs.read", args: { root: ROOT_ID, path: name, offset }, roots, timeoutMs: 60_000 });
      if (r.kind !== "result" || !r.ok) return text || undefined;
      const part = r.result as { text: string; truncated: boolean };
      text += part.text;
      if (!part.truncated || part.text.length === 0) break;
      offset += part.text.length;
    }
    return text.slice(0, MAX_TEXT) || undefined;
  }
}
