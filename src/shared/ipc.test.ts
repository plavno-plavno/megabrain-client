import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APPROVAL_INVOKE, IpcValidationError, MAIN_INVOKE, validateInvoke } from "./ipc.js";

const preload = readFileSync(new URL("../preload/preload.ts", import.meta.url), "utf8");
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
    // Путь строкой из renderer'а не принимается: папку выбирает пользователь в диалоге main.
    expect(() => validateInvoke(MAIN_INVOKE, "roots.pick", ["/home/user"])).toThrow(IpcValidationError);
    expect(() => validateInvoke(MAIN_INVOKE, "link.open", [{ url: "not a url" }])).toThrow(IpcValidationError);
    expect(validateInvoke(MAIN_INVOKE, "dialog.send", [{ text: "привет" }])).toEqual([{ text: "привет" }]);
  });

  it("язык интерфейса: только чтение, без аргументов, в обоих окнах — свой канал", () => {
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
    expect(new Set(channelsIn(preload))).toEqual(new Set(Object.keys(MAIN_INVOKE)));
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
});
