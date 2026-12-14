import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { languageFromLocale, translate } from "../shared/i18n.js";
import { currentLanguage, tr, translateFor } from "./i18n.js";
import { LanguageService } from "./language.js";

const file = () => join(mkdtempSync(join(tmpdir(), "mb-lang-")), "language.json");

describe("Язык интерфейса: выбор в main", () => {
  it("поздний ответ профиля не откатывает новый выбор пользователя", async () => {
    const s = new LanguageService({ file: file(), osLocale: () => "ru", fetchProfile: async () => "en" });
    const previous = s.refresh();
    s.set("ar");
    await previous;
    expect(s.view()).toEqual({ language: "ar", rtl: true });
  });

  it("до входа: последний известный язык, иначе язык ОС, иначе русский", () => {
    const f = file();
    expect(new LanguageService({ file: f, osLocale: () => "de-DE", fetchProfile: () => undefined }).language).toBe("de");
    expect(new LanguageService({ file: f, osLocale: () => "ja-JP", fetchProfile: () => undefined }).language).toBe("ru");
    expect(new LanguageService({ file: f, osLocale: () => undefined, fetchProfile: () => undefined }).language).toBe("ru");
    writeFileSync(f, JSON.stringify({ language: "ar" }));
    const s = new LanguageService({ file: f, osLocale: () => "de-DE", fetchProfile: () => undefined });
    expect(s.view()).toEqual({ language: "ar", rtl: true });
    expect(currentLanguage()).toBe("ar");
  });

  it("язык из профиля cortex сохраняется локально и сообщается окнам", async () => {
    const f = file();
    const changes: string[] = [];
    const s = new LanguageService({ file: f, osLocale: () => "en-US", fetchProfile: async () => "fi", onChange: (l) => changes.push(l) });
    expect(s.language).toBe("en");
    expect(await s.refresh()).toBe("fi");
    expect(changes).toEqual(["fi"]);
    expect(JSON.parse(readFileSync(f, "utf8"))).toEqual({ language: "fi" });
    expect(currentLanguage()).toBe("fi");
    await s.refresh();
    expect(changes).toEqual(["fi"]);
  });

  it("cortex недоступен или прислал неизвестный код — язык не меняется", async () => {
    const f = file();
    writeFileSync(f, JSON.stringify({ language: "pl" }));
    const failing = new LanguageService({ file: f, osLocale: () => "en", fetchProfile: () => Promise.reject(new Error("unavailable")) });
    expect(await failing.refresh()).toBe("pl");
    const unknown = new LanguageService({ file: f, osLocale: () => "en", fetchProfile: async () => "xx" });
    expect(await unknown.refresh()).toBe("pl");
  });

  it("локаль ОС сводится к языку", () => {
    expect(languageFromLocale("en-US")).toBe("en");
    expect(languageFromLocale("ur_PK")).toBe("ur");
    expect(languageFromLocale("SV")).toBe("sv");
    expect(languageFromLocale("pt-BR")).toBeUndefined();
    expect(languageFromLocale("")).toBeUndefined();
  });
});

describe("Переводы строк main", () => {
  it("без перевода — русский ключ с подстановками; перевод — с теми же подстановками", () => {
    expect(translateFor("ru", "{tool}: требуется ваше решение", { tool: "web.fetch" })).toBe("web.fetch: требуется ваше решение");
    expect(translateFor("en", "Нужно согласование")).toBe("Approval required");
    expect(translate({ "{tool}: требуется ваше решение": "{tool}: your decision is needed" }, "{tool}: требуется ваше решение", { tool: "x" })).toBe("x: your decision is needed");
    expect(translate({}, "{n} мс")).toBe("{n} мс");
    expect(typeof tr("Отмена")).toBe("string");
  });
});
