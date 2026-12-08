import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MegabrainApi, UiEvent } from "@/lib/api";
import { AppI18n, I18nProvider, rich, useI18n, useT } from "./index";

vi.mock("./messages", () => ({
  loadMessages: async (lang: string) => (lang === "ar" ? { "Отправка…": "جارٍ الإرسال…", "{ms} мс": "{ms} مللي ثانية" } : {}),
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
  it("русский по умолчанию: строки как в коде, подстановки на месте", () => {
    render(<Probe />);
    expect(screen.getByTestId("probe").textContent).toBe("Отправка…|12 мс|Нет связи|Код на +48.");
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
});
