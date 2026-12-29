import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MegabrainApi, UiEvent } from "@/lib/api";
import { AppI18n, I18nProvider, rich, useI18n, useT } from "./index";

vi.mock("./messages", () => ({
  loadMessages: async (lang: string) => (lang === "en" ? { "Отправка…": "Sending…" } : lang === "ar" ? { "Отправка…": "جارٍ الإرسال…", "{ms} мс": "{ms} مللي ثانية" } : {}),
}));

function Probe() {
  const t = useT();
  const { lang, locale } = useI18n();
  return (
    <p data-testid="probe" data-lang={lang} data-locale={locale}>
      {t("Отправка…")}|{t("{ms} мс", { ms: 12 })}|{t("Нет связи")}|{rich(t("Код на {phone}."), { phone: <b>+48</b> })}
    </p>
  );
}

afterEach(() => {
  cleanup();
  delete (globalThis as { megabrain?: unknown }).megabrain;
  document.documentElement.lang = "ru";
  document.documentElement.dir = "ltr";
});

describe("Переводы интерфейса", () => {
  it("без провайдера остаются исходные строки с подстановками", () => {
    render(<Probe />);
    expect(screen.getByTestId("probe").textContent).toBe("Отправка…|12 мс|Нет связи|Код на +48.");
  });

  it("без сохранённого языка приложение запускается на английском", async () => {
    render(<AppI18n><Probe /></AppI18n>);
    const probe = await screen.findByTestId("probe");
    expect(probe.dataset.locale).toBe("en-GB");
    expect(probe.textContent).toContain("Sending…");
    expect(document.documentElement.lang).toBe("en");
  });

  it("арабский: перевод, запасной русский, направление справа налево и локаль дат", async () => {
    render(
      <I18nProvider lang="ar">
        <Probe />
      </I18nProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("probe").dataset.lang).toBe("ar"));
    expect(screen.getByTestId("probe").textContent).toBe("جارٍ الإرسال…|12 مللي ثانية|Нет связи|Код на +48.");
    expect(screen.getByTestId("probe").dataset.locale).toBe("ar");
    expect(document.documentElement.dir).toBe("rtl");
    expect(document.documentElement.lang).toBe("ar");
  });

  it("язык приходит из main и меняется событием", async () => {
    let listener: ((e: UiEvent) => void) | undefined;
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getLanguage: async () => ({ language: "de", rtl: false }),
      onEvent: (l) => {
        listener = l;
        return () => undefined;
      },
    };
    render(
      <AppI18n>
        <Probe />
      </AppI18n>,
    );
    await waitFor(() => expect(screen.getByTestId("probe").dataset.lang).toBe("de"));
    expect(document.documentElement.dir).toBe("ltr");
    act(() => listener?.({ kind: "language", language: "ar", rtl: true }));
    await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
  });

  it("workspace-search-ui: Полнота переводов строк поиска во всех словарях локализации", () => {
    const dir = join(process.cwd(), "renderer/lib/i18n");
    const keysObj = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8")) as Record<string, string>;
    const allKeys = Object.keys(keysObj);
    const searchKeys = [
      "Поиск",
      "Поиск по рабочему пространству",
      "Все",
      "Чаты",
      "Пространства и треды",
      "Только это пространство",
      "Показать ещё",
      "Ничего не найдено",
      "Вернуться к последним",
      "Просмотр исторического фрагмента переписки",
      "Режим чтения истории (текущий диалог активен)",
      "Показано: {n}",
    ];
    for (const sk of searchKeys) {
      expect(allKeys).toContain(sk);
    }

    const vars = (s: string) =>
      [...s.matchAll(/\{(\w+)\}/g)]
        .map((m) => m[1])
        .sort()
        .join(",");

    for (const lang of ["en", "de", "es", "sv", "fi", "pl", "ar", "ur"] as const) {
      const dict = JSON.parse(readFileSync(join(dir, `${lang}.json`), "utf8")) as Record<string, string>;
      for (const k of allKeys) {
        expect(dict[k], `missing key "${k}" in ${lang}.json`).toBeTruthy();
        expect(vars(dict[k]!), `mismatched placeholders for "${k}" in ${lang}.json`).toBe(vars(k));
      }
    }
  });

  it("docx-editor-ui: Перевод элементов редактора на все поддерживаемые языки без пропусков", () => {
    const dir = join(process.cwd(), "renderer/lib/i18n");
    const keysObj = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8")) as Record<string, string>;
    const allKeys = Object.keys(keysObj);
    const docxKeys = [
      "Новый документ Word",
      "Доработать с агентом",
      "Сохранить в docs/",
      "Сохранить на месте",
      "Сохранить как копию",
      "Загрузить последнюю",
      "Перезаписать",
      "Параметры страницы",
      "Структура документа",
      "Скачать .docx",
      "Печать / PDF",
      "Word · {pages} стр. · {words} слов",
      "Слов: {n}",
      "Символов: {n}",
      "Стр. (оценка): {n}",
    ];
    for (const dk of docxKeys) {
      expect(allKeys).toContain(dk);
    }

    const vars = (s: string) =>
      [...s.matchAll(/\{(\w+)\}/g)]
        .map((m) => m[1])
        .sort()
        .join(",");

    for (const lang of ["en", "de", "es", "sv", "fi", "pl", "ar", "ur"] as const) {
      const dict = JSON.parse(readFileSync(join(dir, `${lang}.json`), "utf8")) as Record<string, string>;
      for (const dk of docxKeys) {
        expect(dict[dk], `missing docx key "${dk}" in ${lang}.json`).toBeTruthy();
        expect(vars(dict[dk]!), `mismatched placeholders for "${dk}" in ${lang}.json`).toBe(vars(dk));
      }
    }
  });

  it("quota-indicator-ui: Полный словарь переводов и RTL-раскладка", async () => {
    const dir = join(process.cwd(), "renderer/lib/i18n");
    const keysObj = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8")) as Record<string, string>;
    const allKeys = Object.keys(keysObj);
    const quotaKeys = [
      "Квота",
      "Квота токенов",
      "Квота токенов: {percent}%",
      "Сессионное окно",
      "Сессионное окно ({h} ч)",
      "Недельный лимит",
      "Бюджет отдела «{name}»",
      "Лимит организации",
      "Отсчёт с первого запроса",
      "Сброс: {time}",
      "Исчерпана ваша квота токенов",
      "Исчерпан бюджет отдела «{name}»",
      "Исчерпан общий лимит организации",
      "Отправка доступна после {time}",
      "Проверить статус",
    ];
    for (const qk of quotaKeys) expect(allKeys).toContain(qk);

    const vars = (s: string) =>
      [...s.matchAll(/\{(\w+)\}/g)]
        .map((m) => m[1])
        .sort()
        .join(",");

    for (const lang of ["en", "de", "es", "sv", "fi", "pl", "ar", "ur"] as const) {
      const dict = JSON.parse(readFileSync(join(dir, `${lang}.json`), "utf8")) as Record<string, string>;
      for (const qk of quotaKeys) {
        expect(dict[qk], `missing quota key "${qk}" in ${lang}.json`).toBeTruthy();
        expect(vars(dict[qk]!), `mismatched placeholders for "${qk}" in ${lang}.json`).toBe(vars(qk));
      }
    }

    render(
      <I18nProvider lang="ur">
        <Probe />
      </I18nProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("probe").dataset.lang).toBe("ur"));
    expect(document.documentElement.dir).toBe("rtl");
  });
});
