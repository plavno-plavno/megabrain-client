import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import { compileDocx, createBlueprintFromTemplate } from "../shared/docx-kit/index.js";
import type { ExecutorResponse, RunRequest } from "../shared/executor-protocol.js";
import { applyDialogEvent, emptyDialog, type DialogEvent } from "../shared/dialog.js";
import { MAIN_INVOKE, IpcValidationError, validateInvoke } from "../shared/ipc.js";
import { withExtensions } from "../shared/space-files.js";
import type { UiEvent } from "../shared/ui.js";
import { ByteLruCache } from "./byte-lru-cache.js";
import { canOpen, safeName, SpaceActions, toSafeDocxSlug } from "./space-actions.js";
import { SpaceFiles, SpaceFilesError } from "./space-files.js";

const file = { path: "inbox/offer.pdf", size: 3, mediaType: "application/pdf", createdAt: "2026-12-09T10:00:00.000Z", author: { user: "user:2" } };

/** Stub gateway: responds to `files.*` based on request type. */
function harness(opts: { reply?: (m: Record<string, unknown>) => unknown; executor?: (m: Omit<RunRequest, "id">) => ExecutorResponse | Promise<ExecutorResponse> } = {}) {
  const sent: Record<string, unknown>[] = [];
  const runs: Omit<RunRequest, "id">[] = [];
  const reply =
    opts.reply ??
    ((m) => {
      const id = m.requestId;
      if (m.type === "files.list") return { type: "files.listing", requestId: id, files: [file] };
      if (m.type === "files.upload")
        return {
          type: "files.upload.ready",
          requestId: id,
          uploadId: "u1",
          url: "http://127.0.0.1:18333/put",
          targetPath: "inbox/offer.pdf",
          expiresAt: "2099-01-01T00:00:00.000Z",
          maxBytes: 100,
        };
      if (m.type === "files.upload.confirm") return { type: "files.uploaded", requestId: id, file };
      if (m.type === "files.download") return { type: "files.download.ready", requestId: id, url: "http://127.0.0.1:18333/get", expiresAt: "x" };
      if (m.type === "files.write") return { type: "files.written", requestId: id, file: { ...file, path: m.path, mediaType: m.mediaType ?? "text/plain" } };
      if (m.type === "files.delete") return { type: "files.deleted", requestId: id, path: m.path };
      return undefined;
    });
  const sf: SpaceFiles = new SpaceFiles({
    send: (m) => {
      sent.push(m);
      const r = reply(m);
      if (r) queueMicrotask(() => ((r as { type: string }).type === "error" ? sf.onError(r as { code: string; message: string; ref?: string }) : sf.onRaw(r)));
      return true;
    },
    executor: {
      request: async (m) => {
        runs.push(m);
        if (opts.executor) return opts.executor(m);
        if (m.tool === "fs.upload") return { kind: "result", id: "x", ok: true, result: { size: 3, sha256: "a".repeat(64) } };
        if (m.tool === "internal.extractDocumentText") {
          return { kind: "result", id: "x", ok: true, result: { text: "Коммерческое предложение", total: 24, truncated: false, mediaType: "application/pdf" } };
        }
        const offset = (m.args as { offset?: number }).offset ?? 0;
        return { kind: "result", id: "x", ok: true, result: offset === 0 ? { text: "Коммерческое ", truncated: true } : { text: "предложение", truncated: false } };
      },
    },
    uploadFileTypes: () => ["pdf", "txt"],
    timeoutMs: 500,
  });
  return { sf, sent, runs };
}

describe("conversation: Файлы и вложения", () => {
  it("conversation: Пользователь удаляет файл — files.delete по requestId, ошибка шлюза доходит с кодом, путь проверяет IPC", async () => {
    const { sf, sent } = harness({
      reply: (m) =>
        m.path === "inbox/gone.pdf"
          ? { type: "error", code: "not_found", message: "file not found", ref: m.requestId }
          : { type: "files.deleted", requestId: m.requestId, path: m.path },
    });
    await sf.delete("inbox/offer.pdf");
    expect(sent[0]).toMatchObject({ type: "files.delete", path: "inbox/offer.pdf" });
    await expect(sf.delete("inbox/gone.pdf")).rejects.toMatchObject({ code: "not_found" });
    expect(() => validateInvoke(MAIN_INVOKE, "space.delete", [{ path: "inbox/offer.pdf" }])).not.toThrow();
    expect(() => validateInvoke(MAIN_INVOKE, "space.delete", [{ path: ".derived/inbox/offer.pdf.txt" }])).toThrow(IpcValidationError);
  });

  it("conversation: Пользователь прикладывает файл — ссылка, отправка исполнителем, текст документа, подтверждение", async () => {
    const { sf, sent, runs } = harness();
    const f = await sf.upload("/home/u/Документы/offer.pdf", 3);
    expect(f.path).toBe("inbox/offer.pdf");
    expect(sent.map((m) => m.type)).toEqual(["files.upload", "files.upload.confirm"]);
    expect(sent[0]).toMatchObject({ name: "offer.pdf", size: 3 });
    // The worker reads the file: root is the file's directory, and types are checked against device policy.
    expect(runs[0]).toMatchObject({ tool: "fs.upload", roots: [{ id: "attach", path: "/home/u/Документы" }], uploadFileTypes: ["pdf", "txt"] });
    expect(runs[0]?.args).toMatchObject({ root: "attach", path: "offer.pdf", uploadUrl: "http://127.0.0.1:18333/put", targetPath: "inbox/offer.pdf" });
    // Document text is assembled from fs.read chunks and sent along with size and hash verification.
    expect(sent[1]).toMatchObject({ uploadId: "u1", size: 3, sha256: "a".repeat(64), text: "Коммерческое предложение" });
  });

  it("conversation: Файл не прошёл проверку исполнителя — загрузка не подтверждается", async () => {
    const { sf, sent } = harness({ executor: () => ({ kind: "result", id: "x", ok: false, error: { code: "denied_by_policy", message: "file type is not allowed" } }) });
    await expect(sf.upload("/tmp/a.exe", 3)).rejects.toMatchObject({ code: "denied_by_policy" });
    expect(sent.map((m) => m.type)).toEqual(["files.upload"]);
  });

  it("текстовый файл отправляется без извлечения текста", async () => {
    const { sf, sent, runs } = harness();
    await sf.upload("/tmp/notes.txt", 3);
    expect(runs.map((r) => r.tool)).toEqual(["fs.upload"]);
    expect(sent[1]).not.toHaveProperty("text");
  });

  it("ошибка шлюза с ref запроса и нет связи — ошибка с кодом", async () => {
    const { sf } = harness({ reply: (m) => ({ type: "error", code: "not_found", message: "file not found", ref: m.requestId }) });
    await expect(sf.downloadUrl("inbox/none")).rejects.toEqual(new SpaceFilesError("not_found", "file not found"));
    const offline = new SpaceFiles({ send: () => false, executor: { request: vi.fn() }, uploadFileTypes: () => undefined });
    await expect(offline.list()).rejects.toMatchObject({ code: "offline" });
  });

  it("чужие сообщения не перехватываются, ответ без ожидающего запроса поглощается", () => {
    const { sf } = harness();
    expect(sf.onRaw({ type: "assistant.message" })).toBe(false);
    expect(sf.onRaw({ type: "files.listing", requestId: "unknown", files: [] })).toBe(true);
    expect(sf.onError({ code: "internal", message: "x", ref: "user.message" })).toBe(false);
  });

  it("разрыв связи завершает ожидающие запросы", async () => {
    const { sf } = harness({ reply: () => undefined });
    const p = sf.list();
    sf.abortAll("connection lost");
    await expect(p).rejects.toMatchObject({ code: "unavailable" });
  });

  it("conversation: Агент сохранил результат — карточка артефакта в ленте; вложения реплики в снимке", () => {
    const finished = withExtensions({ type: "tool.finished", cursor: "1-0", toolCallId: "c1", tool: "space.save_artifact@1", outcome: "ok" } satisfies DialogEvent as DialogEvent, {
      artifact: { path: "artifacts/harness/r/report.md", title: "Сводка", mediaType: "text/markdown" },
    });
    let s = applyDialogEvent(emptyDialog(), finished);
    expect(s.items[0]).toMatchObject({ kind: "tool", artifact: { path: "artifacts/harness/r/report.md", title: "Сводка" } });
    // Out-of-schema field is not forwarded.
    expect(withExtensions({ type: "tool.finished" }, { artifact: { path: 1 } })).toEqual({ type: "tool.finished" });

    const snap = withExtensions(
      { type: "stream.snapshot", cursor: "1", messages: [{ role: "user", id: "0", text: "что в файле?" }], pendingApprovals: [], tasks: [] } as DialogEvent,
      { messages: [{ id: "0", attachments: ["inbox/offer.pdf"] }] },
    );
    s = applyDialogEvent(s, snap);
    expect(s.items[0]).toMatchObject({ kind: "user", text: "что в файле?", attachments: ["inbox/offer.pdf"] });
  });

  it("IPC: вложения — только пути пространства, раздел .derived/ и выход за пределы отклоняются", () => {
    expect(() => validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "x", attachments: ["inbox/a.pdf"] }])).not.toThrow();
    expect(() => validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "x", attachments: ["/etc/passwd"] }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "space.open", [{ path: ".derived/inbox/a.pdf.txt" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "space.save", [{ path: "inbox/../../x" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "space.list", [{ prefix: ".derived/" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "space.attachPaths", [{ paths: Array.from({ length: 11 }, () => "/tmp/a") }])).toThrow(IpcValidationError);
  });
});

describe("SpaceActions", () => {
  const deps = (over: Partial<ConstructorParameters<typeof SpaceActions>[0]> = {}) => {
    const events: UiEvent[] = [];
    const opened: string[] = [];
    const a = new SpaceActions({
      files: { upload: async () => file, downloadUrl: async () => "http://127.0.0.1:18333/get" },
      emit: (e) => events.push(e),
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async (p) => (opened.push(p), ""),
      fetch: (async () => new Response("данные")) as unknown as typeof fetch,
      ...over,
    });
    return { a, events, opened };
  };

  it("conversation: Пользователь прикладывает файл — состояние вложения приходит событиями", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mb-attach-"));
    await writeFile(join(dir, "offer.pdf"), "pdf");
    const { a, events } = deps();
    const ids = await a.attachPaths([join(dir, "offer.pdf"), join(dir, "нет.pdf")]);
    expect(ids).toHaveLength(2);
    await vi.waitFor(() => expect(events.filter((e) => e.kind === "attachment" && e.state === "ready")).toHaveLength(1));
    expect(events).toContainEqual(expect.objectContaining({ kind: "attachment", name: "offer.pdf", state: "uploading" }));
    expect(events).toContainEqual(expect.objectContaining({ kind: "attachment", name: "offer.pdf", state: "ready", path: "inbox/offer.pdf" }));
    expect(events).toContainEqual(expect.objectContaining({ kind: "attachment", name: "нет.pdf", state: "failed", error: "not_found" }));
  });

  it("conversation: Открыть результат — безопасный тип скачивается и открывается, исполняемый только сохраняется", async () => {
    const { a, opened } = deps();
    await a.open("artifacts/harness/r/report.md");
    expect(opened).toHaveLength(1);
    expect(await readFile(opened[0] as string, "utf8")).toBe("данные");
    await expect(a.open("artifacts/harness/r/run.sh")).rejects.toMatchObject({ code: "unsupported" });
    expect(canOpen("x/setup.exe")).toBe(false);
    expect(canOpen("x/Отчёт.XLSX")).toBe(true);
  });

  it("сохранение — в выбранный путь; отмена диалога ничего не пишет", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mb-save-"));
    const target = join(dir, "out.md");
    expect(await deps({ pickSavePath: async () => target }).a.save("artifacts/a/b/report.md")).toBe(true);
    expect(await readFile(target, "utf8")).toBe("данные");
    expect(await deps().a.save("artifacts/a/b/report.md")).toBe(false);
  });

  it("safeName убирает разделители пути и ведущие точки", () => {
    expect(safeName("../etc/passwd")).toBe("__etc_passwd");
    expect(safeName(".bashrc")).toBe("_bashrc");
  });
});

describe("SpaceFiles & SpaceActions: контекст общего пространства", () => {
  it("SpaceFiles передаёт spaceId в list, upload, upload.confirm, downloadUrl и delete, не добавляя его для личного диалога", async () => {
    const { sf, sent } = harness();
    await sf.list("artifacts/", "spc_1");
    await sf.upload("/tmp/notes.txt", 3, "spc_1", "th_1");
    await sf.downloadUrl("docs/x.md", "spc_1");
    await sf.delete("inbox/a.pdf", "spc_1");

    expect(sent[0]).toMatchObject({ type: "files.list", prefix: "artifacts/", spaceId: "spc_1" });
    expect(sent[1]).toMatchObject({ type: "files.upload", name: "notes.txt", spaceId: "spc_1", originThreadId: "th_1" });
    expect(sent[2]).toMatchObject({ type: "files.upload.confirm", uploadId: "u1", spaceId: "spc_1" });
    expect(sent[3]).toMatchObject({ type: "files.download", path: "docs/x.md", spaceId: "spc_1" });
    expect(sent[4]).toMatchObject({ type: "files.delete", path: "inbox/a.pdf", spaceId: "spc_1" });

    await sf.list();
    expect(sent[5]).not.toHaveProperty("spaceId");
  });

  it("SpaceActions маркирует события вложений streamKey/spaceId и передаёт spaceId в upload/open/save", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mb-spc-attach-"));
    await writeFile(join(dir, "offer.pdf"), "pdf");
    const uploadSpy = vi.fn(async (_abs: string, _size: number, _spaceId?: string) => file);
    const downloadSpy = vi.fn(async (_path: string, _spaceId?: string) => "http://127.0.0.1:18333/get");
    const saveTarget = join(dir, "saved.md");
    const events: UiEvent[] = [];
    const actions = new SpaceActions({
      files: { upload: uploadSpy, downloadUrl: downloadSpy },
      emit: (e) => events.push(e),
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [join(dir, "offer.pdf")],
      pickSavePath: async () => saveTarget,
      openPath: async () => "",
      fetch: (async () => new Response("данные")) as unknown as typeof fetch,
    });

    await actions.attachPicked({ spaceId: "spc_1", streamKey: "space:spc_1:thread:th_1" });
    await vi.waitFor(() => expect(events.some((e) => e.kind === "attachment" && e.state === "ready")).toBe(true));
    expect(uploadSpy).toHaveBeenCalledWith(join(dir, "offer.pdf"), 3, "spc_1", "th_1");
    expect(events).toContainEqual(expect.objectContaining({ kind: "attachment", streamKey: "space:spc_1:thread:th_1", spaceId: "spc_1", state: "uploading" }));
    expect(events).toContainEqual(expect.objectContaining({ kind: "attachment", streamKey: "space:spc_1:thread:th_1", spaceId: "spc_1", state: "ready" }));

    await actions.open("docs/x.md", "spc_1");
    await actions.save("artifacts/r/out.md", "spc_1");
    expect(downloadSpy).toHaveBeenNthCalledWith(1, "docs/x.md", "spc_1");
    expect(downloadSpy).toHaveBeenNthCalledWith(2, "artifacts/r/out.md", "spc_1");
  });

  it("предпросмотр артефактов извлекает текст в исполнителе и очищает временные файлы даже после ошибки", async () => {
    const { runTool } = await import("../executor/run.js");
    const { minimalPdf, minimalDocx, minimalXlsx } = await import("../../test/fixtures/docs.js");
    const { sf, sent, runs } = harness({ executor: (m) => runTool({ ...m, id: "preview" }) });
    const dir = await mkdtemp(join(tmpdir(), "mb-test-preview-"));
    let data: Buffer = minimalPdf("Sales report");
    const a = new SpaceActions({
      files: sf,
      emit: () => undefined,
      tempDir: () => dir,
      downloadsDir: () => dir,
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: vi.fn(),
      fetch: async () => new Response(new Uint8Array(data)),
    });
    try {
      const pdf = await a.readPreview("artifacts/r/test.PDF", "spc_1");
      expect(pdf).toMatchObject({ kind: "document", text: expect.stringContaining("Sales report") });
      expect(sent[0]).toMatchObject({ type: "files.download", path: "artifacts/r/test.PDF", spaceId: "spc_1" });
      data = await minimalDocx("План продаж");
      expect(await a.readPreview("artifacts/r/test.docx")).toMatchObject({ kind: "document", text: expect.stringContaining("План продаж") });
      data = await minimalXlsx([["Статья", 125]]);
      expect(await a.readPreview("artifacts/r/test.xlsx")).toMatchObject({ kind: "document", text: expect.stringContaining("Статья\t125") });
      expect(runs.map((r) => r.tool)).toEqual([
        "internal.extractDocumentText",
        "internal.extractDocumentText",
        "internal.extractDocumentText",
      ]);
      expect(await readdir(dir)).toEqual([]);
      data = Buffer.from("broken");
      await expect(a.readPreview("artifacts/r/broken.docx")).rejects.toMatchObject({ code: "failed" });
      expect(await readdir(dir)).toEqual([]);
      await expect(a.readPreview("artifacts/r/run.exe")).rejects.toMatchObject({ code: "unsupported" });
      await expect(a.writeText("artifacts/r/test.docx", "file")).rejects.toMatchObject({ code: "unsupported" });
      await expect(a.readPreview("artifacts/r/image.png")).rejects.toMatchObject({ code: "unsupported" });
      data = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      expect(await a.readPreview("artifacts/r/image.png")).toEqual({ kind: "image", dataUrl: "data:image/png;base64,iVBORw0KGgo=" });
      expect(sent).toHaveLength(6);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("SpaceFiles.write, SpaceActions.readText/writeText и IPC space.readText/space.writeText", async () => {
    const { sf, sent } = harness();
    const written = await sf.write("docs/config.json", '{"a":1}', "application/json; charset=utf-8", "spc_1");
    expect(written.path).toBe("docs/config.json");
    expect(sent[0]).toMatchObject({ type: "files.write", path: "docs/config.json", content: '{"a":1}', spaceId: "spc_1" });

    const writeSpy = vi.fn(async (p: string, _c: string, _mt?: string, _sid?: string) => ({ ...file, path: p }));
    const a = new SpaceActions({
      files: { upload: async () => file, downloadUrl: async () => "http://127.0.0.1:18333/get", write: writeSpy },
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
      fetch: (async () => new Response('{"ok":true}')) as unknown as typeof fetch,
    });
    expect(await a.readText("docs/config.json", "spc_1")).toBe('{"ok":true}');
    await expect(a.readText("docs/photo.png", "spc_1")).rejects.toMatchObject({ code: "unsupported" });

    await a.writeText("docs/config.json", '{"ok":false}', "spc_1");
    expect(writeSpy).toHaveBeenCalledWith("docs/config.json", '{"ok":false}', "application/json; charset=utf-8", "spc_1");
    await expect(a.writeText("docs/big.txt", "a".repeat(2 * 1024 * 1024 + 1))).rejects.toMatchObject({ code: "too_large" });

    const binActions = new SpaceActions({
      files: { upload: async () => file, downloadUrl: async () => "http://127.0.0.1:18333/get" },
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
      fetch: (async () => new Response(new Uint8Array([0x48, 0x00, 0x49]))) as unknown as typeof fetch,
    });
    await expect(binActions.readText("inbox/bad.txt")).rejects.toMatchObject({ code: "unsupported" });

    expect(() => validateInvoke(MAIN_INVOKE, "space.readText", [{ path: "docs/config.json", spaceId: "spc_1" }])).not.toThrow();
    expect(() => validateInvoke(MAIN_INVOKE, "space.writeText", [{ path: "docs/config.json", content: "{}", spaceId: "spc_1" }])).not.toThrow();
    expect(() => validateInvoke(MAIN_INVOKE, "space.writeText", [{ path: ".derived/x.txt", content: "{}" }])).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "space.attachBuffers", [
        { files: [{ name: "shot.png", data: new Uint8Array([0x89, 0x50]) }], spaceId: "spc_1", streamKey: "space:spc_1:thread:th_1" },
      ]),
    ).not.toThrow();
    expect(() => validateInvoke(MAIN_INVOKE, "space.attachBuffers", [{ files: [] }])).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "space.attachBuffers", [
        { files: Array.from({ length: 11 }, (_, i) => ({ name: `f${i}.txt`, data: new Uint8Array([1]) })) },
      ]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "space.attachBuffers", [
        { files: [{ name: "a.txt", data: new Uint8Array([1]) }], extra: 1 },
      ]),
    ).toThrow(IpcValidationError);
  });

  it("SpaceFiles.upload разрешает симлинки на файл в другом каталоге, сохраняя исходное имя", async () => {
    const targetDir = await mkdtemp(join(tmpdir(), "mb-sym-target-"));
    const linkDir = await mkdtemp(join(tmpdir(), "mb-sym-link-"));
    const target = join(targetDir, "actual-name.txt");
    const link = join(linkDir, "linked-report.txt");
    await writeFile(target, "hello symlink");
    await symlink(target, link);

    const { sf, sent, runs } = harness();
    await sf.upload(link, 13, "spc_1");

    expect(sent[0]).toMatchObject({ type: "files.upload", name: "linked-report.txt", spaceId: "spc_1" });
    expect(runs[0]).toMatchObject({
      tool: "fs.upload",
      roots: [{ id: "attach", path: targetDir }],
      args: { root: "attach", path: "actual-name.txt" },
    });
  });

  it("SpaceActions.attachBuffers загружает файл из памяти через временный файл, очищает его и прокидывает ошибки", async () => {
    const events: UiEvent[] = [];
    const seenFiles: { path: string; bytes: Uint8Array; spaceId?: string }[] = [];
    const actions = new SpaceActions({
      files: {
        upload: async (absPath, _size, spaceId) => {
          seenFiles.push({ path: absPath, bytes: await readFile(absPath), spaceId });
          if (absPath.endsWith(".exe")) throw new SpaceFilesError("denied_by_policy", "file type is not allowed");
          return { ...file, path: "inbox/shot.png", size: 4 };
        },
        downloadUrl: async () => "http://127.0.0.1:18333/get",
      },
      emit: (e) => events.push(e),
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
    });

    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const ids = await actions.attachBuffers(
      [
        { name: "shot.png", data: png },
        { name: "bad.exe", data: new Uint8Array([0x4d, 0x5a]) },
      ],
      { spaceId: "spc_1", streamKey: "space:spc_1:thread:th_1" },
    );
    expect(ids).toHaveLength(2);

    await vi.waitFor(() => expect(events.some((e) => e.kind === "attachment" && e.name === "shot.png" && e.state === "ready")).toBe(true));
    await vi.waitFor(() => expect(events.some((e) => e.kind === "attachment" && e.name === "bad.exe" && e.state === "failed")).toBe(true));

    const seenPng = seenFiles.find((f) => f.path.endsWith("shot.png"));
    expect(seenPng?.bytes).toEqual(Buffer.from(png));
    expect(seenPng?.spaceId).toBe("spc_1");
    expect(events).toContainEqual(expect.objectContaining({ kind: "attachment", name: "shot.png", state: "ready", path: "inbox/shot.png", spaceId: "spc_1", streamKey: "space:spc_1:thread:th_1" }));
    expect(events).toContainEqual(expect.objectContaining({ kind: "attachment", name: "bad.exe", state: "failed", error: "denied_by_policy", spaceId: "spc_1", streamKey: "space:spc_1:thread:th_1" }));
    await expect(readFile(seenPng!.path)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("SpaceActions: downloadHtml (<=10 МБ), readReport (<=2 МБ), readThumbnail (PNG/JPEG/WebP, отклонение SVG, <=512 КБ) и openHtmlInBrowser", async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
    const svgBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const validReport = JSON.stringify({
      status: "passed",
      kind: "presentation",
      iterations: 2,
      maxIterations: 3,
      build: { electron: "45.7.0", bytes: 1024 },
      checks: { errors: 0, warnings: 0, viewports: [{ name: "desktop", pass: true }] },
    });

    const payloads = new Map<string, Uint8Array>([
      ["http://127.0.0.1/deck.html", Buffer.from("<!doctype html><html><body>OK</body></html>")],
      ["http://127.0.0.1/huge.html", new Uint8Array(10 * 1024 * 1024 + 1)],
      ["http://127.0.0.1/deck.report.json", Buffer.from(validReport)],
      ["http://127.0.0.1/huge.report.json", new Uint8Array(2 * 1024 * 1024 + 1)],
      ["http://127.0.0.1/broken.report.json", Buffer.from("{not json")],
      ["http://127.0.0.1/thumb.png", pngBytes],
      ["http://127.0.0.1/thumb.jpg", jpgBytes],
      ["http://127.0.0.1/thumb.webp", webpBytes],
      ["http://127.0.0.1/evil.svg", svgBytes],
      ["http://127.0.0.1/spoofed.png", svgBytes],
      ["http://127.0.0.1/huge.png", new Uint8Array(512 * 1024 + 1)],
    ]);

    const openedPaths: string[] = [];
    const actions = new SpaceActions({
      files: {
        upload: async () => file,
        downloadUrl: async (p) => `http://127.0.0.1/${p.split("/").pop()}`,
      },
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async (p) => {
        openedPaths.push(p);
        return "";
      },
      fetch: (async (url: string) => new Response(new Uint8Array(payloads.get(url) ?? new Uint8Array()))) as unknown as typeof fetch,
    });

    // downloadHtml
    const html = await actions.downloadHtml("artifacts/r/deck.html", "spc_1");
    expect(Buffer.from(html).toString("utf8")).toContain("OK");
    await expect(actions.downloadHtml("artifacts/r/huge.html")).rejects.toMatchObject({ code: "too_large" });
    await expect(actions.downloadHtml("docs/notes.md")).rejects.toMatchObject({ code: "unsupported" });

    // readReport
    const rep = await actions.readReport("artifacts/r/deck.report.json", "spc_1");
    expect(rep.status).toBe("passed");
    expect(rep.build?.electron).toBe("45.7.0");
    await expect(actions.readReport("artifacts/r/huge.report.json")).rejects.toMatchObject({ code: "too_large" });
    await expect(actions.readReport("artifacts/r/broken.report.json")).rejects.toMatchObject({ code: "invalid_report" });

    // readThumbnail: PNG, JPEG, WebP succeed; SVG, spoofed extension, and >512 KB fail.
    expect(await actions.readThumbnail("artifacts/r/thumb.png")).toMatch(/^data:image\/png;base64,/);
    expect(await actions.readThumbnail("artifacts/r/thumb.jpg")).toMatch(/^data:image\/jpeg;base64,/);
    expect(await actions.readThumbnail("artifacts/r/thumb.webp")).toMatch(/^data:image\/webp;base64,/);
    await expect(actions.readThumbnail("artifacts/r/evil.svg")).rejects.toMatchObject({ code: "unsupported" });
    await expect(actions.readThumbnail("artifacts/r/spoofed.png")).rejects.toMatchObject({ code: "unsupported" });
    await expect(actions.readThumbnail("artifacts/r/huge.png")).rejects.toMatchObject({ code: "too_large" });

    // openHtmlInBrowser requires explicit confirmation and writes temp copy into megabrain-pages/.
    await expect(actions.openHtmlInBrowser("artifacts/r/deck.html", false)).rejects.toMatchObject({ code: "confirmation_required" });
    expect(openedPaths).toHaveLength(0);
    await actions.openHtmlInBrowser("artifacts/r/deck.html", true, "spc_1");
    expect(openedPaths).toHaveLength(1);
    expect(openedPaths[0]).toContain("megabrain-pages");
    expect(openedPaths[0]).toMatch(/deck\.html$/);
    expect(await readFile(openedPaths[0]!, "utf8")).toContain("OK");
  });

  it("SpaceFiles.write передаёт encoding=base64 и expectedSha256 и пробрасывает conflict", async () => {
    const sent: Record<string, unknown>[] = [];
    const sf = new SpaceFiles({
      send: (m) => {
        sent.push(m);
        return true;
      },
      executor: { request: async () => ({ id: "1", kind: "result", ok: true, result: {} }) },
      uploadFileTypes: () => undefined,
    });

    const expected = "a".repeat(64);
    const updatedSha = "b".repeat(64);
    const writeP = sf.write("docs/report.docx", "UEsDBAo=", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "spc_1", {
      encoding: "base64",
      expectedSha256: expected,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: "files.write",
      path: "docs/report.docx",
      content: "UEsDBAo=",
      encoding: "base64",
      expectedSha256: expected,
      spaceId: "spc_1",
    });
    sf.onRaw({
      type: "files.written",
      requestId: sent[0]!.requestId,
      file: { ...file, path: "docs/report.docx", sha256: updatedSha },
    });
    const written = await writeP;
    expect(written.sha256).toBe(updatedSha);

    const conflictP = sf.write("docs/report.docx", "UEsDBAo=", undefined, "spc_1", {
      encoding: "base64",
      expectedSha256: expected,
    });
    expect(sf.onError({ code: "conflict", message: "stale version", ref: sent[1]!.requestId as string })).toBe(true);
    await expect(conflictP).rejects.toMatchObject({ code: "conflict" });
  });

  it("SpaceActions readDocx / writeDocx / createDocx работают только в main с лимитом 10 МБ и защитой от ZIP-бомб", async () => {
    expect(toSafeDocxSlug("Квартальный отчёт Q4.docx")).toBe("kvartalnyy-otchet-q4");
    expect(toSafeDocxSlug("../evil/../../name")).toBe("evil-name");
    expect(toSafeDocxSlug("   ")).toBe("document");

    const bp = createBlueprintFromTemplate("report", "Отчёт Q4");
    const compiled = await compileDocx(bp);

    const bombZip = new JSZip();
    bombZip.file("word/document.xml", "<w:document><w:body/></w:document>");
    bombZip.file("../escape.xml", "bad");
    const traversalBytes = await bombZip.generateAsync({ type: "uint8array" });

    const store = new Map<string, Uint8Array>([
      ["docs/report.docx", compiled.bytes],
      ["docs/huge.docx", new Uint8Array(10 * 1024 * 1024 + 1)],
      ["docs/traversal.docx", traversalBytes],
    ]);
    const writeCalls: Array<{ path: string; content: string; encoding?: string; expectedSha256?: string }> = [];

    const actions = new SpaceActions({
      files: {
        upload: async () => file,
        downloadUrl: async (p) => `http://127.0.0.1/${encodeURIComponent(p)}`,
        list: async () => [{ ...file, path: "docs/kvartalnyy-otchet.docx" }],
        write: async (p, content, mediaType, _spaceId, opts) => {
          writeCalls.push({ path: p, content, encoding: opts?.encoding, expectedSha256: opts?.expectedSha256 });
          const decoded = opts?.encoding === "base64" ? new Uint8Array(Buffer.from(content, "base64")) : new TextEncoder().encode(content);
          store.set(p, decoded);
          return { ...file, path: p, size: decoded.byteLength, mediaType: mediaType ?? file.mediaType };
        },
      },
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
      fetch: (async (url: string) => {
        const key = decodeURIComponent(new URL(url).pathname.slice(1));
        const body = store.get(key);
        return body ? new Response(new Uint8Array(body)) : new Response(null, { status: 404 });
      }) as unknown as typeof fetch,
    });

    const readRes = await actions.readDocx("docs/report.docx");
    expect(readRes.fidelity).toBe("lossless");
    expect(readRes.warnings).toEqual([]);
    expect(readRes.blueprint).toEqual(bp);
    expect(readRes.sha256).toBe(compiled.sha256);
    expect("bytes" in (readRes as unknown as Record<string, unknown>)).toBe(false);

    await expect(actions.readDocx("docs/huge.docx")).rejects.toMatchObject({ code: "too_large" });
    await expect(actions.readDocx("docs/traversal.docx")).rejects.toMatchObject({ code: "invalid_docx" });
    await expect(actions.readDocx("docs/notes.md")).rejects.toMatchObject({ code: "unsupported" });

    const updatedBp = { ...bp, meta: { ...bp.meta, title: "Обновлённый Q4" } };
    const writeRes = await actions.writeDocx("docs/report.docx", updatedBp, readRes.sha256);
    expect(writeCalls[0]!.encoding).toBe("base64");
    expect(writeCalls[0]!.expectedSha256).toBe(readRes.sha256);
    expect(writeRes.sha256).not.toBe(readRes.sha256);
    const reread = await actions.readDocx("docs/report.docx");
    expect(reread.blueprint.meta.title).toBe("Обновлённый Q4");

    const created = await actions.createDocx({ name: "Квартальный отчёт", template: "memo" });
    expect(created.file.path).toBe("docs/kvartalnyy-otchet-2.docx");
    expect(created.blueprint.blocks.some((b) => b.type === "callout")).toBe(true);
  });

  it("SpaceActions.readPreview поддерживает BMP по сигнатуре байтов и отклоняет подмененный BMP (Stage 2)", async () => {
    const bmpBytes = new Uint8Array([0x42, 0x4d, 0x36, 0x00, 0x00, 0x00]);
    const badBytes = new TextEncoder().encode("not a bmp");
    const store = new Map<string, Uint8Array>([
      ["inbox/scan.bmp", bmpBytes],
      ["inbox/fake.bmp", badBytes],
    ]);
    const actions = new SpaceActions({
      files: {
        upload: async () => file,
        downloadUrl: async (p) => `http://127.0.0.1:18333/${encodeURIComponent(p)}`,
      },
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
      fetch: (async (url: string) => {
        const key = decodeURIComponent(new URL(url).pathname.slice(1));
        const body = store.get(key);
        return body ? new Response(new Uint8Array(body)) : new Response(null, { status: 404 });
      }) as unknown as typeof fetch,
    });

    const ok = await actions.readPreview("inbox/scan.bmp");
    expect(ok.kind).toBe("image");
    if (ok.kind === "image") {
      expect(ok.dataUrl.startsWith("data:image/bmp;base64,")).toBe(true);
    }
    await expect(actions.readPreview("inbox/fake.bmp")).rejects.toMatchObject({ code: "unsupported" });
  });

  it("SpaceFiles поддерживает команды contexts.* и проброс sourceScope/versionId в readBlocks (Stage 3)", async () => {
    const sent: Record<string, unknown>[] = [];
    const now = "2026-12-15T00:00:00.000Z";
    const summary = {
      id: "ctx_1",
      level: "space" as const,
      scopeId: "shared:spc_a",
      spaceId: "spc_a",
      name: "Тендер Ромашка",
      description: "Документы тендера",
      isDefault: false,
      verified: false,
      memberCount: 1,
      shareCount: 0,
      createdBy: "u1",
      updatedAt: now,
    };
    const member = {
      refType: "file" as const,
      refScope: "shared:spc_a",
      refId: "docs/contract.pdf",
      addedBy: "u1",
      addedAt: now,
    };
    const share = {
      id: "shr_1",
      contextId: "ctx_1",
      mode: "snapshot" as const,
      snapshotId: "snap_1",
      snapshotAt: now,
      targetType: "space" as const,
      targetId: "spc_b",
      permissions: ["search", "read"] as const,
      canReshare: false,
      grantedBy: "u1",
      createdAt: now,
    };

    const sf: SpaceFiles = new SpaceFiles({
      send: (m) => {
        sent.push(m);
        const reqId = String(m.requestId);
        queueMicrotask(() => {
          if (m.type === "contexts.list") sf.onRaw({ type: "contexts.listing", requestId: reqId, contexts: [summary] });
          else if (m.type === "contexts.active")
            sf.onRaw({
              type: "contexts.active.result",
              requestId: reqId,
              items: [{ kind: "named", id: "ctx_1", label: "Тендер Ромашка", contextId: "ctx_1", shareId: "shr_1", mode: "snapshot", snapshotAt: now }],
              hasDepartmentContext: false,
              hasCompanyContext: true,
            });
          else if (m.type === "contexts.get")
            sf.onRaw({ type: "contexts.detail", requestId: reqId, context: { ...summary, members: [member], shares: [share], readOnly: false } });
          else if (m.type === "contexts.create")
            sf.onRaw({ type: "contexts.created", requestId: reqId, context: { ...summary, members: [member], shares: [], readOnly: false } });
          else if (m.type === "contexts.update")
            sf.onRaw({ type: "contexts.updated", requestId: reqId, context: { ...summary, name: "Тендер 2026" } });
          else if (m.type === "contexts.members.add" || m.type === "contexts.members.remove")
            sf.onRaw({ type: "contexts.members.updated", requestId: reqId, contextId: "ctx_1", members: m.type === "contexts.members.add" ? [member] : [] });
          else if (m.type === "contexts.share")
            sf.onRaw({ type: "contexts.shared", requestId: reqId, share });
          else if (m.type === "contexts.share.revoke")
            sf.onRaw({ type: "contexts.share.revoked", requestId: reqId, contextId: "ctx_1", shareId: "shr_1" });
          else if (m.type === "context.blocks")
            sf.onRaw({
              type: "context.blocks.result",
              requestId: reqId,
              path: "docs/contract.pdf",
              mediaType: "application/pdf",
              totalPages: 2,
              blocks: [{ blockIndex: 0, parentId: "p1", sectionPath: "Page 1", text: "Цена 100", anchor: { kind: "pdf", page: 1 } }],
            });
        });
        return true;
      },
      executor: { request: async () => ({ id: "1", kind: "result", ok: true, result: {} }) },
      uploadFileTypes: () => undefined,
    });

    const list = await sf.listContexts({ spaceId: "spc_a", includeShared: true });
    expect(list).toHaveLength(1);
    const active = await sf.activeContexts({ spaceId: "spc_b", threadId: "thr_1" });
    expect(active.hasDepartmentContext).toBe(false);
    expect(active.hasCompanyContext).toBe(true);
    expect(active.items[0]!.mode).toBe("snapshot");

    const created = await sf.createContext({ spaceId: "spc_a", name: "Тендер Ромашка", members: [{ refType: "file", refId: "docs/contract.pdf" }] });
    expect(created.id).toBe("ctx_1");
    const detail = await sf.getContext({ contextId: "ctx_1", spaceId: "spc_a" });
    expect(detail.members).toHaveLength(1);
    const updated = await sf.updateContext({ contextId: "ctx_1", spaceId: "spc_a", name: "Тендер 2026" });
    expect(updated.name).toBe("Тендер 2026");
    expect(await sf.addContextMembers({ contextId: "ctx_1", spaceId: "spc_a", members: [{ refType: "file", refId: "docs/contract.pdf" }] })).toHaveLength(1);
    expect(await sf.removeContextMember({ contextId: "ctx_1", spaceId: "spc_a", refType: "file", refScope: "shared:spc_a", refId: "docs/contract.pdf" })).toEqual([]);
    const shared = await sf.shareContext({ contextId: "ctx_1", spaceId: "spc_a", mode: "snapshot", targetType: "space", targetId: "spc_b" });
    expect(shared.id).toBe("shr_1");
    const revoked = await sf.revokeContextShare({ contextId: "ctx_1", shareId: "shr_1", spaceId: "spc_a" });
    expect(revoked).toEqual({ contextId: "ctx_1", shareId: "shr_1" });

    const blocks = await sf.readBlocks("docs/contract.pdf", "spc_b", { sourceScope: "shared:spc_a", versionId: "v1", threadId: "thr_1" });
    expect(blocks.blocks[0]!.text).toBe("Цена 100");
    expect(sent.find((m) => m.type === "context.blocks")).toMatchObject({
      path: "docs/contract.pdf",
      spaceId: "spc_b",
      sourceScope: "shared:spc_a",
      versionId: "v1",
      threadId: "thr_1",
    });

    // Cross-scope readBlocks never falls back to downloading from the wrong space
    const actions = new SpaceActions({
      files: {
        upload: async () => file,
        downloadUrl: async () => {
          throw new Error("must not download from wrong space");
        },
        readBlocks: async () => {
          throw new SpaceFilesError("forbidden", "share revoked");
        },
        extractPdfPages: async () => ({ pages: [], totalPages: 0 }),
      },
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
    });
    await expect(actions.readBlocks("docs/contract.pdf", "spc_b", { sourceScope: "shared:spc_a" })).rejects.toMatchObject({
      code: "forbidden",
    });
  });

  it("space-context-stage-4: SpaceFiles.readTable и SpaceActions.readTable (gateway + in-memory fallback без cross-scope утечки)", async () => {
    const sent: Record<string, unknown>[] = [];
    const sf = new SpaceFiles({
      send: (m) => {
        sent.push(m);
        const reqId = m.requestId as string;
        queueMicrotask(() => {
          if (m.type === "context.table") {
            sf.onRaw({
              type: "context.table.result",
              requestId: reqId,
              path: "docs/sales.xlsx",
              format: "xlsx",
              sheets: [
                {
                  name: "Продажи",
                  columns: ["Region", "Amount"],
                  rows: [{ Region: "Север", Amount: 120 }],
                  totalRows: 1,
                  truncated: false,
                },
              ],
            });
          }
        });
        return true;
      },
      executor: { request: async () => ({ id: "1", kind: "result", ok: true, result: {} }) },
      uploadFileTypes: () => undefined,
    });

    const remote = await sf.readTable("docs/sales.xlsx", "spc_b", {
      sourceScope: "shared:spc_a",
      versionId: "v1",
      threadId: "thr_1",
    });
    expect(remote.format).toBe("xlsx");
    expect(remote.sheets[0]?.name).toBe("Продажи");
    expect(sent[0]).toMatchObject({
      type: "context.table",
      path: "docs/sales.xlsx",
      spaceId: "spc_b",
      sourceScope: "shared:spc_a",
      versionId: "v1",
      threadId: "thr_1",
    });

    // Same-scope fallback when gateway does not support context.table: parses CSV in memory in main
    const csvBytes = Buffer.from("\uFEFFРегион;Выручка\nСевер;150\nЮг;200\n", "utf8");
    const actionsFallback = new SpaceActions({
      files: {
        upload: async () => file,
        downloadUrl: async () => "https://s3.local/sales.csv",
        readTable: async () => {
          throw new SpaceFilesError("unknown_type", "unsupported");
        },
      },
      fetch: async () => new Response(new Uint8Array(csvBytes), { status: 200 }),
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
    });
    const parsedCsv = await actionsFallback.readTable("docs/sales.csv", "spc_a");
    expect(parsedCsv.format).toBe("csv");
    expect(parsedCsv.sheets[0]).toMatchObject({
      columns: ["Регион", "Выручка"],
      totalRows: 2,
      truncated: false,
      rows: [
        { Регион: "Север", Выручка: 150 },
        { Регион: "Юг", Выручка: 200 },
      ],
    });

    // Cross-scope MUST NEVER fall back to downloading from the caller's space
    const actionsCrossScope = new SpaceActions({
      files: {
        upload: async () => file,
        downloadUrl: async () => {
          throw new Error("must not download cross-scope file");
        },
        readTable: async () => {
          throw new SpaceFilesError("unavailable", "gateway offline");
        },
      },
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
    });
    await expect(
      actionsCrossScope.readTable("docs/sales.xlsx", "spc_b", { sourceScope: "shared:spc_a" }),
    ).rejects.toMatchObject({ code: "unavailable" });
  });

  it("space-context-stage-5: проброс verified, expiresAt, expired, sensitivity, level и departmentName через SpaceFiles и withExtensions", async () => {
    const expires = "2027-06-01T00:00:00.000Z";
    const past = "2025-01-01T00:00:00.000Z";
    const sf = new SpaceFiles({
      send: (m) => {
        const reqId = m.requestId as string;
        queueMicrotask(() => {
          if (m.type === "contexts.active") {
            sf.onRaw({
              type: "contexts.active.result",
              requestId: reqId,
              items: [
                {
                  kind: "department",
                  id: "ctx_dept_sales",
                  contextId: "ctx_dept_sales",
                  label: "Продажи",
                  level: "department",
                  departmentName: "Продажи",
                  sourceScope: "dept:7",
                  verified: true,
                  expiresAt: expires,
                  sensitivity: "internal",
                },
              ],
              hasDepartmentContext: true,
              hasCompanyContext: true,
            });
          } else if (m.type === "context.blocks") {
            sf.onRaw({
              type: "context.blocks.result",
              requestId: reqId,
              path: "docs/policy.docx",
              mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              blocks: [{ blockIndex: 0, parentId: "p1", sectionPath: "Регламент", text: "Текст", anchor: { kind: "doc", heading: "Регламент" } }],
              verified: true,
              expiresAt: expires,
              sensitivity: "internal",
            });
          } else if (m.type === "context.table") {
            sf.onRaw({
              type: "context.table.result",
              requestId: reqId,
              path: "docs/kpi.xlsx",
              format: "xlsx",
              sheets: [{ name: "KPI", columns: ["A"], rows: [{ A: 1 }], totalRows: 1, truncated: false }],
              verified: true,
              expiresAt: expires,
              sensitivity: "confidential",
            });
          }
        });
        return true;
      },
      executor: { request: async () => ({ id: "1", kind: "result", ok: true, result: {} }) },
      uploadFileTypes: () => undefined,
    });

    const active = await sf.activeContexts({ spaceId: "spc_1", threadId: "thr_1" });
    expect(active.items[0]).toMatchObject({
      kind: "department",
      level: "department",
      departmentName: "Продажи",
      verified: true,
      expiresAt: expires,
      sensitivity: "internal",
    });

    const blocks = await sf.readBlocks("docs/policy.docx", "spc_1", { sourceScope: "company:acme" });
    expect(blocks).toMatchObject({ verified: true, expiresAt: expires, sensitivity: "internal" });

    const table = await sf.readTable("docs/kpi.xlsx", "spc_1", { sourceScope: "dept:7" });
    expect(table).toMatchObject({ verified: true, expiresAt: expires, sensitivity: "confidential" });

    const msg = withExtensions(
      { type: "assistant.message", cursor: "1-0", responseId: "r1", text: "Ответ [1]" } satisfies DialogEvent as DialogEvent,
      {
        citations: [
          {
            index: 1,
            citationId: "c1",
            sourceId: "docs/policy.pdf",
            scope: "company:acme",
            filePath: "docs/policy.pdf",
            title: "Политика",
            snippet: "Выдержка",
            anchor: { kind: "pdf", page: 2 },
            verified: true,
            level: "company",
            expiresAt: past,
            expired: true,
            sensitivity: "internal",
          },
        ],
      },
    ) as DialogEvent & { citations?: Array<Record<string, unknown>> };
    expect(msg.citations?.[0]).toMatchObject({
      verified: true,
      level: "company",
      expiresAt: past,
      expired: true,
      sensitivity: "internal",
    });
  });

  it("client-runtime-efficiency: Потоковое прерывание загрузки слишком большого Markdown без Content-Length", async () => {
    const CHUNK_SIZE = 64 * 1024;
    const TOTAL_CHUNKS = Math.ceil((25 * 1024 * 1024) / CHUNK_SIZE); // 25 MiB stream

    const runCase = async (call: (a: SpaceActions) => Promise<string>) => {
      let producedBytes = 0;
      let canceled = false;
      let signalAborted = false;

      const actions = new SpaceActions({
        files: { upload: async () => file, downloadUrl: async () => "http://127.0.0.1:18333/huge" },
        emit: () => undefined,
        tempDir: () => tmpdir(),
        downloadsDir: () => tmpdir(),
        pickFiles: async () => [],
        pickSavePath: async () => undefined,
        openPath: async () => "",
        fetch: (async (_url: string, init?: RequestInit) => {
          init?.signal?.addEventListener("abort", () => {
            signalAborted = true;
          });
          let sentChunks = 0;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sentChunks >= TOTAL_CHUNKS) {
                controller.close();
                return;
              }
              sentChunks += 1;
              const chunk = new Uint8Array(CHUNK_SIZE);
              chunk.fill(0x61); // 'a'
              producedBytes += chunk.byteLength;
              controller.enqueue(chunk);
            },
            cancel() {
              canceled = true;
            },
          });
          // Intentionally omit Content-Length header to simulate chunked streaming response.
          return new Response(stream, { status: 200 });
        }) as unknown as typeof fetch,
      });

      await expect(call(actions)).rejects.toMatchObject({ code: "too_large" });
      expect(canceled).toBe(true);
      expect(signalAborted).toBe(true);
      // Aborted immediately after crossing 2 MiB threshold, nowhere near 25 MiB.
      expect(producedBytes).toBeLessThanOrEqual(2 * 1024 * 1024 + 2 * CHUNK_SIZE);
    };

    await runCase((a) => a.readMarkdown("docs/huge.md"));
    await runCase((a) => a.readText("docs/huge.txt"));
  });

  it("client-runtime-efficiency: Успешное чтение текстового файла в пределах лимита 2 МБ", async () => {
    const exactLimitText = `# Заголовок\n${"б".repeat(512 * 1024)}`; // ~1 MiB valid UTF-8
    const encoded = new TextEncoder().encode(exactLimitText);
    const maxExactBytes = new Uint8Array(2 * 1024 * 1024);
    maxExactBytes.fill(0x78); // 'x' — exactly 2 MiB

    const makeStream = (bytes: Uint8Array, chunkSize = 64 * 1024) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < bytes.byteLength; i += chunkSize) {
            controller.enqueue(bytes.subarray(i, Math.min(bytes.byteLength, i + chunkSize)));
          }
          controller.close();
        },
      });

    const actions = new SpaceActions({
      files: {
        upload: async () => file,
        downloadUrl: async (p) => `http://127.0.0.1:18333/${encodeURIComponent(p)}`,
      },
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
      fetch: (async (url: string) => {
        if (url.includes("exact.txt")) return new Response(makeStream(maxExactBytes), { status: 200 });
        return new Response(makeStream(encoded), { status: 200 });
      }) as unknown as typeof fetch,
    });

    expect(await actions.readMarkdown("docs/readme.md")).toBe(exactLimitText);
    const twoMbText = await actions.readText("docs/exact.txt");
    expect(twoMbText.length).toBe(2 * 1024 * 1024);
  });

  it("client-ui-performance: Однократное извлечение текста крупного документа в SpaceFiles.extract", async () => {
    const { runTool } = await import("../executor/run.js");
    const { clearExtractCache, getExtractParseCount, resetExtractParseCount } = await import("../executor/extract.js");
    const { minimalDocx } = await import("../../test/fixtures/docs.js");
    clearExtractCache();
    resetExtractParseCount();

    const dir = await mkdtemp(join(tmpdir(), "mb-sf-single-extract-"));
    try {
      const largeBody = "Договор поставки раздел. ".repeat(35_000); // > 800 KB of extracted text (> 3x 256 KiB chunks)
      const docxBytes = await minimalDocx(largeBody);
      const localPath = join(dir, "large-contract.docx");
      await writeFile(localPath, docxBytes);

      const { sf, sent, runs } = harness({
        executor: (m) => {
          if (m.tool === "fs.upload") {
            return { kind: "result", id: "up", ok: true, result: { size: docxBytes.byteLength, sha256: "b".repeat(64) } };
          }
          return runTool({ ...m, id: "ext" });
        },
      });

      await sf.upload(localPath, docxBytes.byteLength);
      const extractRuns = runs.filter((r) => r.tool === "internal.extractDocumentText" || r.tool === "fs.read");
      expect(extractRuns).toHaveLength(1);
      expect(extractRuns[0]?.tool).toBe("internal.extractDocumentText");
      expect(getExtractParseCount()).toBe(1);

      const confirmMsg = sent.find((m) => m.type === "files.upload.confirm") as { text?: string } | undefined;
      expect(confirmMsg?.text?.length).toBeGreaterThan(500_000);
      expect(confirmMsg?.text).toContain("Договор поставки раздел.");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("client-ui-performance: Вынос разбора DOCX/XLSX и PDF в ExecutorHost с прямой передачей Uint8Array", async () => {
    const { runTool } = await import("../executor/run.js");
    const { minimalPdf, minimalXlsx } = await import("../../test/fixtures/docs.js");
    const bp = createBlueprintFromTemplate("blank", "Исполнитель");
    const compiledFixture = await compileDocx(bp);
    const xlsxBytes = await minimalXlsx([
      ["Статья", "Сумма"],
      ["Серверы", 1200],
    ]);
    const pdfBytes = minimalPdf("Executor PDF page 1");

    let simulateCrashOnce = false;
    const { sf, runs } = harness({
      executor: async (m) => {
        if (simulateCrashOnce) {
          simulateCrashOnce = false;
          return { kind: "result", id: "crash", ok: false, error: { code: "failed", message: "executor crashed" } };
        }
        return runTool({ ...m, id: "exec-doc" });
      },
    });

    const payloads: Record<string, Uint8Array> = {
      "docs/spec.docx": compiledFixture.bytes,
      "docs/budget.xlsx": new Uint8Array(xlsxBytes),
      "docs/guide.pdf": new Uint8Array(pdfBytes),
    };

    const actions = new SpaceActions({
      files: sf,
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
      fetch: (async (url: string) => {
        const key = Object.keys(payloads).find((k) => url.includes(encodeURIComponent(k))) ?? "docs/spec.docx";
        return new Response(new Uint8Array(payloads[key]!));
      }) as unknown as typeof fetch,
    });

    // Override downloadUrl to encode path so our fetch stub serves exact file bytes.
    vi.spyOn(sf, "downloadUrl").mockImplementation(async (p) => `http://127.0.0.1:18333/${encodeURIComponent(p)}`);
    vi.spyOn(sf, "readTable").mockRejectedValue(new SpaceFilesError("unavailable", "gateway fallback"));
    vi.spyOn(sf, "readBlocks").mockRejectedValue(new SpaceFilesError("unavailable", "gateway fallback"));

    // 1. DOCX parse & compile run in ExecutorHost with direct Uint8Array (no base64).
    const readRes = await actions.readDocx("docs/spec.docx");
    expect(readRes.blueprint.meta.title).toBe("Исполнитель");
    const writeRes = await actions.writeDocx("docs/spec.docx", readRes.blueprint);
    expect(writeRes.wordCount).toBeGreaterThanOrEqual(0);

    // 2. XLSX tabular parsing runs in ExecutorHost with direct Uint8Array.
    const tableRes = await actions.readTable("docs/budget.xlsx");
    expect(tableRes.format).toBe("xlsx");
    expect(tableRes.sheets[0]?.columns).toEqual(["Статья", "Сумма"]);

    // 3. PDF per-page extraction runs in ExecutorHost with direct Uint8Array (no base64).
    const blocksRes = await actions.readBlocks("docs/guide.pdf");
    expect(blocksRes.blocks[0]?.text).toContain("Executor PDF page 1");

    expect(runs.map((r) => r.tool)).toEqual([
      "internal.parseDocx",
      "internal.compileDocx",
      "internal.parseTabular",
      "internal.extractPdfPages",
    ]);
    for (const r of runs) {
      const args = r.args as { bytes?: unknown; base64?: unknown };
      expect(args.base64).toBeUndefined();
      if (r.tool !== "internal.compileDocx") {
        expect(args.bytes).toBeInstanceOf(Uint8Array);
      }
    }

    // 4. Simulated executor crash returns clean error without taking down main, and next request recovers.
    actions.invalidateCache("docs/spec.docx");
    simulateCrashOnce = true;
    await expect(actions.readDocx("docs/spec.docx")).rejects.toMatchObject({ code: "failed" });
    const recovered = await actions.readDocx("docs/spec.docx");
    expect(recovered.blueprint.meta.title).toBe("Исполнитель");
  });

  it("client-ui-performance: Оперативный LRU-кэш загрузок без записи на диск и с инвалидацией при записи", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mb-lru-nodisk-"));
    try {
      let nowMs = 10_000;
      const cache = new ByteLruCache({ maxBytes: 16, maxEntryBytes: 10, ttlMs: 5_000, now: () => nowMs });
      cache.set("k1", new Uint8Array(8));
      cache.set("k2", new Uint8Array(8));
      expect(cache.totalBytes).toBe(16);
      // Touch k1 so k2 becomes LRU, then insert k3 (8 bytes) -> k2 evicted, budget <= 16.
      const k1First = cache.get("k1");
      expect(k1First?.byteLength).toBe(8);
      // Caller zeroing returned bytes (like PagePreviewManager on slot dispose) must NOT corrupt cached entry.
      cache.set("k3", new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
      expect(cache.get("k2")).toBeUndefined();
      const k3First = cache.get("k3")!;
      k3First.fill(0);
      expect(Array.from(cache.get("k3")!)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(cache.get("k1")?.byteLength).toBe(8);
      expect(cache.totalBytes).toBe(16);
      // Oversized entry (> maxEntryBytes) is skipped without evicting existing entries.
      cache.set("huge", new Uint8Array(12));
      expect(cache.get("huge")).toBeUndefined();
      expect(cache.totalBytes).toBe(16);
      // TTL expiry evicts stale entries.
      nowMs += 6_000;
      expect(cache.get("k1")).toBeUndefined();

      let content = "# Версия 1";
      const downloadUrlSpy = vi.fn(async (p: string) => `http://127.0.0.1:18333/${encodeURIComponent(p)}`);
      const fetchSpy = vi.fn(async () => new Response(content));
      const writeSpy = vi.fn(async (p: string, next: string) => {
        content = next;
        return { ...file, path: p };
      });
      const actionsCache = new ByteLruCache({ maxBytes: 48 * 1024 * 1024 });
      const actions = new SpaceActions({
        files: { upload: async () => file, downloadUrl: downloadUrlSpy, write: writeSpy },
        emit: () => undefined,
        tempDir: () => dir,
        downloadsDir: () => dir,
        pickFiles: async () => [],
        pickSavePath: async () => undefined,
        openPath: async () => "",
        fetch: fetchSpy as unknown as typeof fetch,
        cache: actionsCache,
      });

      // Repeated read hits RAM cache (1 network fetch total) and creates 0 files on disk.
      expect(await actions.readMarkdown("docs/notes.md", "spc_1")).toBe("# Версия 1");
      expect(await actions.readMarkdown("docs/notes.md", "spc_1")).toBe("# Версия 1");
      expect(downloadUrlSpy).toHaveBeenCalledTimes(1);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(await readdir(dir)).toEqual([]);

      // Writing invalidates cached entry -> next read fetches fresh version 2.
      await actions.writeText("docs/notes.md", "# Версия 2", "spc_1");
      expect(await actions.readMarkdown("docs/notes.md", "spc_1")).toBe("# Версия 2");
      expect(downloadUrlSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy).toHaveBeenCalledTimes(2);

      // Logout clears RAM cache completely -> next read misses cache.
      actions.clearCache();
      expect(actionsCache.size).toBe(0);
      expect(actionsCache.totalBytes).toBe(0);
      expect(await actions.readMarkdown("docs/notes.md", "spc_1")).toBe("# Версия 2");
      expect(fetchSpy).toHaveBeenCalledTimes(3);
      expect(await readdir(dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
