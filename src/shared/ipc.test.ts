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
});
