import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APPROVAL_INVOKE, IpcValidationError, MAIN_INVOKE, validateInvoke } from "./ipc.js";

const preload = readFileSync(new URL("../preload/preload.ts", import.meta.url), "utf8");
const bindings = readFileSync(new URL("./client-api.ts", import.meta.url), "utf8");
const approvalPreload = readFileSync(new URL("../preload/approval-preload.ts", import.meta.url), "utf8");
const channelsIn = (src: string) => [...src.matchAll(/invoke\("([a-z.A-Z]+)"/g)].map((m) => m[1] as string);

describe("IPC: фиксированный набор и проверка вызовов (2.3)", () => {
  it("неизвестный канал отклоняется", () => {
    expect(() => validateInvoke(MAIN_INVOKE, "fs.read", [{ path: "/etc/passwd" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "__proto__", [])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "approval.decide", [{ decision: "approve" }])).toThrow(IpcValidationError);
  });

  it("аргументы вне схемы отклоняются", () => {
    expect(() => validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "hi", deviceId: "x" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "hi" }, "extra"])).toThrow(IpcValidationError);
    // A string path from the renderer is not accepted: the user selects the folder via a main dialog.
    expect(() => validateInvoke(MAIN_INVOKE, "roots.pick", ["/home/user"])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "link.open", [{ url: "not a url" }])).toThrow(IpcValidationError);
    expect(validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "привет" }])).toEqual([{ text: "привет" }]);
  });

  it("язык интерфейса: только чтение, без аргументов, в обоих окнах — свой канал", () => {
    expect(validateInvoke(MAIN_INVOKE, "settings.setAvatar", [null])).toEqual([null]);
    expect(() => validateInvoke(MAIN_INVOKE, "settings.setAvatar", ["https://example.com/pic.jpg"])).toThrow(IpcValidationError);
    expect(() => validateInvoke(APPROVAL_INVOKE, "settings.setAvatar", [null])).toThrow(IpcValidationError);
    expect(validateInvoke(MAIN_INVOKE, "settings.setLanguage", ["ar"])).toEqual(["ar"]);
    expect(() => validateInvoke(MAIN_INVOKE, "settings.setLanguage", ["xx"])).toThrow(IpcValidationError);
    expect(() => validateInvoke(APPROVAL_INVOKE, "settings.setLanguage", ["en"])).toThrow(IpcValidationError);
    expect(validateInvoke(MAIN_INVOKE, "settings.getLanguage", [])).toEqual([]);
    expect(() => validateInvoke(MAIN_INVOKE, "settings.getLanguage", [{ language: "ar" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "approval.language", [])).toThrow(IpcValidationError);
    expect(validateInvoke(APPROVAL_INVOKE, "approval.language", [])).toEqual([]);
    expect(() => validateInvoke(APPROVAL_INVOKE, "approval.language", ["ru"])).toThrow(IpcValidationError);
    expect(() => validateInvoke(APPROVAL_INVOKE, "settings.getLanguage", [])).toThrow(IpcValidationError);
  });

  it("в API нет методов чтения файлов, токена и произвольной отправки в шлюз", () => {
    for (const ch of [...Object.keys(MAIN_INVOKE), ...Object.keys(APPROVAL_INVOKE)]) {
      expect(ch).not.toMatch(/token|fs\.|file\.read|readFile|gateway|raw|exec/i);
    }
  });

  it("preload вызывает только каналы из таблицы main, окно согласования — только свои", () => {
    expect(new Set(channelsIn(preload + bindings))).toEqual(new Set(Object.keys(MAIN_INVOKE)));
    expect(new Set([...approvalPreload.matchAll(/invoke\("([a-z.A-Z]+)"/g)].map((m) => m[1]))).toEqual(new Set(Object.keys(APPROVAL_INVOKE)));
  });

  it("collaborative-spaces-ui: Вызов канала пространства с корректным spaceId и путём", () => {
    expect(validateInvoke(MAIN_INVOKE, "space.list", [{ prefix: "docs/", spaceId: "spc_01" }])).toEqual([{ prefix: "docs/", spaceId: "spc_01" }]);
    expect(validateInvoke(MAIN_INVOKE, "space.open", [{ path: "inbox/romashka.pdf", spaceId: "spc_01" }])).toEqual([{ path: "inbox/romashka.pdf", spaceId: "spc_01" }]);
    expect(validateInvoke(MAIN_INVOKE, "space.readMarkdown", [{ path: "artifacts/q3.md" }])).toEqual([{ path: "artifacts/q3.md" }]);
    expect(validateInvoke(MAIN_INVOKE, "space.readMarkdown", [{ path: "docs/notes.md", spaceId: "spc_01" }])).toEqual([
      { path: "docs/notes.md", spaceId: "spc_01" },
    ]);
    expect(validateInvoke(MAIN_INVOKE, "space.save", [{ path: "artifacts/q3.md", spaceId: "spc_01" }])).toEqual([{ path: "artifacts/q3.md", spaceId: "spc_01" }]);
    expect(validateInvoke(MAIN_INVOKE, "space.delete", [{ path: "inbox/old.pdf", spaceId: "spc_01" }])).toEqual([{ path: "inbox/old.pdf", spaceId: "spc_01" }]);
    expect(validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "@sales-report отчёт", spaceId: "spc_01", threadId: "thr_1", mentions: ["agent:sales-report"] }])).toEqual([
      { text: "@sales-report отчёт", spaceId: "spc_01", threadId: "thr_1", mentions: ["agent:sales-report"] },
    ]);
    expect(validateInvoke(MAIN_INVOKE, "threads.list", [{ spaceId: "spc_01" }])).toEqual([{ spaceId: "spc_01" }]);
    expect(validateInvoke(MAIN_INVOKE, "threads.create", [{ spaceId: "spc_01", title: "Q4 Запуск" }])).toEqual([{ spaceId: "spc_01", title: "Q4 Запуск" }]);
    expect(validateInvoke(MAIN_INVOKE, "spaces.list", [])).toEqual([]);
    expect(validateInvoke(MAIN_INVOKE, "spaces.create", [{ title: "Ромашка", description: "Общий запуск" }])).toEqual([{ title: "Ромашка", description: "Общий запуск" }]);
    expect(validateInvoke(MAIN_INVOKE, "artifacts.pin", [{ spaceId: "spc_01", path: "artifacts/q3.md", pinned: true, threadId: "thr_1" }])).toEqual([
      { spaceId: "spc_01", path: "artifacts/q3.md", pinned: true, threadId: "thr_1" },
    ]);
  });

  it("collaborative-spaces-ui: Отклонение пути вне разделов или с обходом каталогов", () => {
    for (const bad of [".derived/inbox/a.pdf.txt", "/etc/passwd", "inbox/../secret", "docs/./a.txt", "other/file.txt"]) {
      expect(() => validateInvoke(MAIN_INVOKE, "space.open", [{ path: bad, spaceId: "spc_01" }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "space.readMarkdown", [{ path: bad, spaceId: "spc_01" }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "space.readPreview", [{ path: bad, spaceId: "spc_01" }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "space.save", [{ path: bad, spaceId: "spc_01" }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "space.delete", [{ path: bad, spaceId: "spc_01" }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "hi", spaceId: "spc_01", attachments: [bad] }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "artifacts.pin", [{ spaceId: "spc_01", path: bad, pinned: true }])).toThrow(IpcValidationError);
    }
    expect(() => validateInvoke(MAIN_INVOKE, "threads.list", [{ spaceId: "../escape" }])).toThrow(IpcValidationError);
  });

  it("collaborative-spaces-ui: Отклонение неизвестного канала или лишних полей", () => {
    expect(() => validateInvoke(MAIN_INVOKE, "spaces.exec", [{ spaceId: "spc_01" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "hi", spaceId: "spc_01", deviceId: "dev-1" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "spaces.create", [{ title: "Команда", token: "leak" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "threads.create", [{ spaceId: "spc_01", title: "Тред", role: "owner" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "artifacts.pin", [{ spaceId: "spc_01", path: "artifacts/a.md", pinned: true, extra: 1 }])).toThrow(IpcValidationError);
  });

  it("html-page-preview: Отклонение недопустимого пути, координат, флага подтверждения или лишних полей", () => {
    const validSha = "a".repeat(64);
    expect(
      validateInvoke(MAIN_INVOKE, "pagePreview.open", [
        { path: "artifacts/r/deck.html", spaceId: "spc_01", expectedSha256: validSha, reportPath: "artifacts/r/deck.report.json" },
      ]),
    ).toEqual([{ path: "artifacts/r/deck.html", spaceId: "spc_01", expectedSha256: validSha, reportPath: "artifacts/r/deck.report.json" }]);
    expect(
      validateInvoke(MAIN_INVOKE, "pagePreview.setBounds", [{ previewId: "p-0123456789abcdef", bounds: { x: 400, y: 60, width: 800, height: 600 } }]),
    ).toEqual([{ previewId: "p-0123456789abcdef", bounds: { x: 400, y: 60, width: 800, height: 600 } }]);
    expect(validateInvoke(MAIN_INVOKE, "pagePreview.setVisible", [{ previewId: "p-0123456789abcdef", visible: false }])).toEqual([
      { previewId: "p-0123456789abcdef", visible: false },
    ]);
    expect(validateInvoke(MAIN_INVOKE, "pagePreview.reload", [{ previewId: "p-0123456789abcdef" }])).toEqual([{ previewId: "p-0123456789abcdef" }]);
    expect(validateInvoke(MAIN_INVOKE, "pagePreview.focus", [{ previewId: "p-0123456789abcdef" }])).toEqual([{ previewId: "p-0123456789abcdef" }]);
    expect(validateInvoke(MAIN_INVOKE, "pagePreview.close", [{ previewId: "p-0123456789abcdef" }])).toEqual([{ previewId: "p-0123456789abcdef" }]);
    expect(validateInvoke(MAIN_INVOKE, "pagePreview.readSource", [{ path: "docs/draft.html" }])).toEqual([{ path: "docs/draft.html" }]);
    expect(validateInvoke(MAIN_INVOKE, "pagePreview.readReport", [{ path: "artifacts/r/deck.report.json" }])).toEqual([
      { path: "artifacts/r/deck.report.json" },
    ]);
    expect(validateInvoke(MAIN_INVOKE, "pagePreview.openInBrowser", [{ path: "artifacts/r/deck.html", confirmed: true }])).toEqual([
      { path: "artifacts/r/deck.html", confirmed: true },
    ]);
    expect(validateInvoke(MAIN_INVOKE, "pagePreview.readThumbnail", [{ path: "artifacts/r/thumb.png", spaceId: "spc_01" }])).toEqual([
      { path: "artifacts/r/thumb.png", spaceId: "spc_01" },
    ]);

    // Invalid paths (.derived/, .., ., absolute)
    for (const badPath of [".derived/artifacts/a.html", "artifacts/../secret.html", "docs/./a.html", "/etc/passwd"]) {
      expect(() => validateInvoke(MAIN_INVOKE, "pagePreview.open", [{ path: badPath }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "pagePreview.readSource", [{ path: badPath }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "pagePreview.readReport", [{ path: badPath }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "pagePreview.openInBrowser", [{ path: badPath, confirmed: true }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "pagePreview.readThumbnail", [{ path: badPath }])).toThrow(IpcValidationError);
    }

    // Negative / invalid bounds
    expect(() =>
      validateInvoke(MAIN_INVOKE, "pagePreview.setBounds", [{ previewId: "p-1", bounds: { x: 0, y: 0, width: -10, height: 100 } }]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "pagePreview.setBounds", [{ previewId: "p-1", bounds: { x: -1, y: 0, width: 100, height: 100 } }]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "pagePreview.setBounds", [{ previewId: "p-1", bounds: { x: 0, y: 0, width: Number.NaN, height: 100 } }]),
    ).toThrow(IpcValidationError);

    // confirmed: false or missing on openInBrowser
    expect(() => validateInvoke(MAIN_INVOKE, "pagePreview.openInBrowser", [{ path: "artifacts/r/deck.html", confirmed: false }])).toThrow(
      IpcValidationError,
    );
    expect(() => validateInvoke(MAIN_INVOKE, "pagePreview.openInBrowser", [{ path: "artifacts/r/deck.html" }])).toThrow(IpcValidationError);

    // Extra properties rejected by .strict()
    expect(() => validateInvoke(MAIN_INVOKE, "pagePreview.open", [{ path: "artifacts/r/deck.html", extra: true }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "pagePreview.setVisible", [{ previewId: "p-1", visible: true, extra: 1 }])).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "pagePreview.openInBrowser", [{ path: "artifacts/r/deck.html", confirmed: true, extra: 1 }]),
    ).toThrow(IpcValidationError);
  });

  it("workspace-search-ui: Отклонение невалидных параметров IPC-каналов поиска", () => {
    // Valid search.query & search.context calls
    expect(
      validateInvoke(MAIN_INVOKE, "search.query", [{ query: "договор", types: ["file", "personal_message"], spaceId: "spc_01", limit: 20, offset: 0 }]),
    ).toEqual([{ query: "договор", types: ["file", "personal_message"], spaceId: "spc_01", limit: 20, offset: 0 }]);
    expect(
      validateInvoke(MAIN_INVOKE, "search.context", [{ scope: "personal", conversationId: "conv-1", messageId: "m-1", radius: 25 }]),
    ).toEqual([{ scope: "personal", conversationId: "conv-1", messageId: "m-1", radius: 25 }]);
    expect(
      validateInvoke(MAIN_INVOKE, "search.context", [{ scope: "space", spaceId: "spc_01", threadId: "thr_1", messageId: "m-9", seq: 42, radius: 10 }]),
    ).toEqual([{ scope: "space", spaceId: "spc_01", threadId: "thr_1", messageId: "m-9", seq: 42, radius: 10 }]);

    // Invalid search.query calls
    expect(() => validateInvoke(MAIN_INVOKE, "search.query", [{ query: "" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.query", [{ query: "   " }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.query", [{ query: "x".repeat(201) }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.query", [{ query: "ok", types: ["invalid_kind"] }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.query", [{ query: "ok", limit: 0 }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.query", [{ query: "ok", limit: 51 }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.query", [{ query: "ok", offset: -1 }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.query", [{ query: "ok", offset: 10_001 }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.query", [{ query: "ok", extra: true }])).toThrow(IpcValidationError);

    // Invalid search.context calls
    expect(() => validateInvoke(MAIN_INVOKE, "search.context", [{ scope: "global", messageId: "m-1" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.context", [{ scope: "personal", conversationId: "conv-1" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.context", [{ scope: "personal", messageId: "m-1" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.context", [{ scope: "space", spaceId: "spc_01", messageId: "m-1" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "search.context", [{ scope: "personal", conversationId: "conv-1", messageId: "m-1", radius: 0 }])).toThrow(
      IpcValidationError,
    );
    expect(() => validateInvoke(MAIN_INVOKE, "search.context", [{ scope: "personal", conversationId: "conv-1", messageId: "m-1", radius: 101 }])).toThrow(
      IpcValidationError,
    );
    expect(() => validateInvoke(MAIN_INVOKE, "search.context", [{ scope: "personal", conversationId: "conv-1", messageId: "m-1", extra: 1 }])).toThrow(
      IpcValidationError,
    );
  });

  it("docx-editor-ui: Отклонение невалидных параметров IPC-каналов документов Word", () => {
    const validSha = "a".repeat(64);
    const validBlueprint = {
      version: 1,
      meta: { title: "Отчёт" },
      page: { size: "A4", orientation: "portrait", margins: "normal" },
      headerFooter: {},
      theme: "corporate",
      blocks: [{ id: "b_1", type: "paragraph", runs: [{ text: "Привет" }] }],
    };

    // Valid calls
    expect(validateInvoke(MAIN_INVOKE, "files.readDocx", [{ path: "docs/report.docx", spaceId: "spc_01" }])).toEqual([
      { path: "docs/report.docx", spaceId: "spc_01" },
    ]);
    expect(
      validateInvoke(MAIN_INVOKE, "files.writeDocx", [
        { path: "docs/report.docx", blueprint: validBlueprint, expectedSha256: validSha, spaceId: "spc_01" },
      ]),
    ).toEqual([{ path: "docs/report.docx", blueprint: validBlueprint, expectedSha256: validSha, spaceId: "spc_01" }]);
    expect(
      validateInvoke(MAIN_INVOKE, "files.createDocx", [{ name: "Квартальный отчёт", title: "Q4", template: "report", spaceId: "spc_01" }]),
    ).toEqual([{ name: "Квартальный отчёт", title: "Q4", template: "report", spaceId: "spc_01" }]);

    // Invalid paths: outside sections, traversal `..`, `.derived/`, wrong extension
    for (const badPath of [
      ".derived/docs/a.docx",
      "docs/../secret.docx",
      "inbox/./a.docx",
      "/etc/passwd.docx",
      "other/report.docx",
      "docs/report.md",
      "docs/report.pdf",
    ]) {
      expect(() => validateInvoke(MAIN_INVOKE, "files.readDocx", [{ path: badPath }])).toThrow(IpcValidationError);
      expect(() => validateInvoke(MAIN_INVOKE, "files.writeDocx", [{ path: badPath, blueprint: validBlueprint }])).toThrow(IpcValidationError);
    }

    // Extra properties rejected by .strict()
    expect(() => validateInvoke(MAIN_INVOKE, "files.readDocx", [{ path: "docs/a.docx", extra: true }])).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "files.writeDocx", [{ path: "docs/a.docx", blueprint: validBlueprint, extra: 1 }]),
    ).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "files.createDocx", [{ name: "a", extra: 1 }])).toThrow(IpcValidationError);

    // Invalid expectedSha256
    expect(() =>
      validateInvoke(MAIN_INVOKE, "files.writeDocx", [{ path: "docs/a.docx", blueprint: validBlueprint, expectedSha256: "not-a-sha" }]),
    ).toThrow(IpcValidationError);

    // Invalid DocBlueprint (empty blocks, unsafe javascript: link, duplicate block ids)
    expect(() =>
      validateInvoke(MAIN_INVOKE, "files.writeDocx", [{ path: "docs/a.docx", blueprint: { version: 1, blocks: [] } }]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "files.writeDocx", [
        {
          path: "docs/a.docx",
          blueprint: {
            version: 1,
            blocks: [{ id: "b_1", type: "paragraph", runs: [{ text: "x", link: "javascript:alert(1)" }] }],
          },
        },
      ]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "files.writeDocx", [
        {
          path: "docs/a.docx",
          blueprint: {
            version: 1,
            blocks: [
              { id: "dup", type: "paragraph", runs: [{ text: "a" }] },
              { id: "dup", type: "paragraph", runs: [{ text: "b" }] },
            ],
          },
        },
      ]),
    ).toThrow(IpcValidationError);

    // Invalid createDocx params
    expect(() => validateInvoke(MAIN_INVOKE, "files.createDocx", [{ name: "   " }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "files.createDocx", [{ name: "ok", template: "unknown_tpl" }])).toThrow(IpcValidationError);
  });

  it("quota-indicator-ui: quotas.get принимает только пустой список аргументов", () => {
    expect(validateInvoke(MAIN_INVOKE, "quotas.get", [])).toEqual([]);
    expect(() => validateInvoke(MAIN_INVOKE, "quotas.get", [{ userId: "user:42" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(APPROVAL_INVOKE, "quotas.get", [])).toThrow(IpcValidationError);
  });

  it("space-context-ui: space.readBlocks и originThreadId валидируются строго", () => {
    expect(validateInvoke(MAIN_INVOKE, "space.readBlocks", [{ path: "docs/reglament.pdf", spaceId: "spc_01" }])).toEqual([
      { path: "docs/reglament.pdf", spaceId: "spc_01" },
    ]);
    expect(validateInvoke(MAIN_INVOKE, "space.readBlocks", [{ path: "inbox/brief.pdf" }])).toEqual([{ path: "inbox/brief.pdf" }]);
    expect(() => validateInvoke(MAIN_INVOKE, "space.readBlocks", [{ path: ".derived/docs/a.pdf.blocks.json" }])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "space.readBlocks", [{ path: "docs/a.pdf", extra: 1 }])).toThrow(IpcValidationError);
    expect(
      validateInvoke(MAIN_INVOKE, "space.attachPick", [{ spaceId: "spc_01", streamKey: "space:spc_01:thr_1", originThreadId: "thr_1" }]),
    ).toEqual([{ spaceId: "spc_01", streamKey: "space:spc_01:thr_1", originThreadId: "thr_1" }]);
  });

  it("space-context-stage-3: 9 каналов contexts.* и расширенный space.readBlocks валидируются строго", () => {
    expect(
      validateInvoke(MAIN_INVOKE, "space.readBlocks", [
        {
          path: "docs/contract.pdf",
          spaceId: "spc_b",
          sourceScope: "shared:spc_a",
          versionId: "v1",
          threadId: "thr_1",
        },
      ]),
    ).toEqual([
      {
        path: "docs/contract.pdf",
        spaceId: "spc_b",
        sourceScope: "shared:spc_a",
        versionId: "v1",
        threadId: "thr_1",
      },
    ]);
    expect(validateInvoke(MAIN_INVOKE, "contexts.list", [])).toEqual([]);
    expect(validateInvoke(MAIN_INVOKE, "contexts.list", [{ spaceId: "spc_a", includeShared: true }])).toEqual([
      { spaceId: "spc_a", includeShared: true },
    ]);
    expect(validateInvoke(MAIN_INVOKE, "contexts.active", [])).toEqual([]);
    expect(
      validateInvoke(MAIN_INVOKE, "contexts.active", [{ spaceId: "spc_b", threadId: "thr_2" }]),
    ).toEqual([{ spaceId: "spc_b", threadId: "thr_2" }]);
    expect(validateInvoke(MAIN_INVOKE, "contexts.get", [{ contextId: "ctx_1", spaceId: "spc_a" }])).toEqual([
      { contextId: "ctx_1", spaceId: "spc_a" },
    ]);
    expect(
      validateInvoke(MAIN_INVOKE, "contexts.create", [
        {
          spaceId: "spc_a",
          name: "Тендер Ромашка",
          description: "Договоры и прайс",
          members: [{ refType: "file", refId: "docs/contract.pdf" }],
        },
      ]),
    ).toEqual([
      {
        spaceId: "spc_a",
        name: "Тендер Ромашка",
        description: "Договоры и прайс",
        members: [{ refType: "file", refId: "docs/contract.pdf" }],
      },
    ]);
    expect(
      validateInvoke(MAIN_INVOKE, "contexts.update", [{ contextId: "ctx_1", spaceId: "spc_a", name: "Тендер 2026" }]),
    ).toEqual([{ contextId: "ctx_1", spaceId: "spc_a", name: "Тендер 2026" }]);
    expect(
      validateInvoke(MAIN_INVOKE, "contexts.addMembers", [
        { contextId: "ctx_1", spaceId: "spc_a", members: [{ refType: "thread", refId: "thr_1", label: "#pricing" }] },
      ]),
    ).toEqual([
      { contextId: "ctx_1", spaceId: "spc_a", members: [{ refType: "thread", refId: "thr_1", label: "#pricing" }] },
    ]);
    expect(
      validateInvoke(MAIN_INVOKE, "contexts.removeMember", [
        { contextId: "ctx_1", spaceId: "spc_a", refType: "file", refScope: "shared:spc_a", refId: "docs/contract.pdf" },
      ]),
    ).toEqual([
      { contextId: "ctx_1", spaceId: "spc_a", refType: "file", refScope: "shared:spc_a", refId: "docs/contract.pdf" },
    ]);
    expect(
      validateInvoke(MAIN_INVOKE, "contexts.share", [
        {
          contextId: "ctx_1",
          spaceId: "spc_a",
          mode: "snapshot",
          targetType: "space",
          targetId: "spc_b",
          expiresAt: "2026-12-31T23:59:59.000Z",
        },
      ]),
    ).toEqual([
      {
        contextId: "ctx_1",
        spaceId: "spc_a",
        mode: "snapshot",
        targetType: "space",
        targetId: "spc_b",
        expiresAt: "2026-12-31T23:59:59.000Z",
      },
    ]);
    expect(validateInvoke(MAIN_INVOKE, "contexts.revokeShare", [{ contextId: "ctx_1", shareId: "shr_1", spaceId: "spc_a" }])).toEqual([
      { contextId: "ctx_1", shareId: "shr_1", spaceId: "spc_a" },
    ]);

    // Invalid payloads rejected by .strict(), path rules, and traversal guards
    expect(() => validateInvoke(MAIN_INVOKE, "contexts.create", [{ name: "   " }])).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "contexts.create", [{ name: "Bad", members: [{ refType: "file", refId: ".derived/docs/a.pdf" }] }]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "contexts.addMembers", [{ contextId: "ctx_1", members: [] }]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "contexts.share", [{ contextId: "ctx_1", mode: "mirror", targetType: "space", targetId: "spc_b" }]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "contexts.share", [{ contextId: "ctx_1", mode: "live", targetType: "space", targetId: "../escape" }]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "contexts.revokeShare", [{ contextId: "ctx_1", shareId: "shr_1", extra: 1 }]),
    ).toThrow(IpcValidationError);
    expect(() =>
      validateInvoke(MAIN_INVOKE, "space.readBlocks", [{ path: "docs/a.pdf", sourceScope: "../bad" }]),
    ).toThrow(IpcValidationError);
  });

  it("space-context-stage-4: space.readTable валидируется строго", () => {
    expect(
      validateInvoke(MAIN_INVOKE, "space.readTable", [
        {
          path: "docs/sales.xlsx",
          spaceId: "spc_b",
          sourceScope: "shared:spc_a",
          versionId: "v1",
          threadId: "thr_1",
        },
      ]),
    ).toEqual([
      {
        path: "docs/sales.xlsx",
        spaceId: "spc_b",
        sourceScope: "shared:spc_a",
        versionId: "v1",
        threadId: "thr_1",
      },
    ]);
    expect(() => validateInvoke(MAIN_INVOKE, "space.readTable", [{ path: ".derived/docs/sales.xlsx.schema.json" }])).toThrow(
      IpcValidationError,
    );
    expect(() => validateInvoke(MAIN_INVOKE, "space.readTable", [{ path: "docs/sales.xlsx", extra: true }])).toThrow(
      IpcValidationError,
    );
    expect(() => validateInvoke(MAIN_INVOKE, "space.readTable", [{ path: "docs/sales.xlsx", sourceScope: "../bad" }])).toThrow(
      IpcValidationError,
    );
  });
});
