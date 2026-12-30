import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyDialog } from "../../src/shared/dialog";
import type { MegabrainApi, UiSnapshot } from "@/lib/api";
import clientPackage from "../../package.json";
import { App } from "./app";
import { ApprovalScreen } from "./approval";

function setup(signedIn = true) {
  const snapshot: UiSnapshot = {
    status: {
      session: { userId: "user:1", state: signedIn ? "signed_in" : "signed_out", email: "user@example.org", ephemeral: false },
      connection: "online",
      policy: { allowRoots: true },
    },
    dialog: {
      ...emptyDialog(),
      items: [
        { kind: "user", id: "m1", text: "План встречи", status: "sent", attachments: ["docs/plan.md"] },
        { kind: "assistant", id: "m2", text: "Готово", final: true },
        {
          kind: "tool", id: "art", tool: "space.save_artifact@1", outcome: "ok",
          artifact: { path: "artifacts/r/plan.docx", title: "План", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
        },
      ],
    },
    roots: [],
    filesEnabled: true,
  };
  const api: Partial<MegabrainApi> = {
    getState: async () => snapshot,
    onEvent: () => () => undefined,
    listConversations: async () => ({ ok: true, value: { currentId: "c1", conversations: [] } }),
    listSpaces: async () => ({ ok: true, value: [] }),
    readSpaceText: async () => ({ ok: true, value: "# План" }),
    readSpacePreview: async () => ({ ok: true, value: { kind: "document", text: "Содержание документа" } }),
    readDocx: async () => ({
      ok: true,
      value: {
        blueprint: {
          version: 1,
          meta: { title: "План" },
          page: { size: "A4", orientation: "portrait", margins: "normal" },
          headerFooter: { showPageNumbers: false },
          theme: "corporate",
          blocks: [{ id: "p-1", type: "paragraph", runs: [{ text: "Содержание документа" }] }],
        },
        fidelity: "lossless",
        warnings: [],
        sha256: "a".repeat(64),
        wordCount: 2,
        sectionsCount: 0,
        estimatedPages: 1,
        size: 1200,
      },
    }),
  };
  vi.stubGlobal("megabrain", api);
  return render(<App />);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  document.documentElement.className = "dark";
});

describe("Оформление рабочего пространства", () => {
  it("показывает версию запущенной сборки до входа и в обоих режимах боковой панели", async () => {
    const version = "v" + clientPackage.version;
    setup(false);
    expect((await screen.findByTestId("client-version")).textContent).toBe(version);
    cleanup();
    setup();
    const sidebar = await screen.findByTestId("sidebar");
    for (const compact of ["false", "true"]) {
      expect(sidebar.getAttribute("data-compact")).toBe(compact);
      const badge = screen.getByTestId("client-version");
      expect(sidebar.contains(badge)).toBe(true);
      expect(badge.textContent).toBe(version);
      expect(badge.dir).toBe("ltr");
      fireEvent.click(screen.getByTestId("sidebar-toggle"));
    }
  });

  it("сохраняет видимость чата, черновик и открытый файл при смене темы и сворачивании меню", async () => {
    setup();
    const input = (await screen.findByTestId("input")) as HTMLTextAreaElement;
    expect(input.classList.contains("text-lg")).toBe(true);
    expect(screen.getByTestId("dialog-column").classList.contains("max-w-chat")).toBe(true);
    expect(screen.getByTestId("composer").classList.contains("max-w-chat")).toBe(true);
    fireEvent.change(input, { target: { value: "Проверить цифры" } });
    fireEvent.click(screen.getByTestId("sent-attachment"));
    const preview = await screen.findByTestId("md-preview-content");
    expect(screen.getByTestId("file-preview-pane").className).toContain("w-[60%]");
    expect(screen.getByTestId("file-preview-pane").className).not.toContain("min-w-[320px]");
    fireEvent.click(screen.getByRole("button", { name: "Свернуть меню" }));
    expect(screen.getByTestId("sidebar").classList.contains("w-16")).toBe(true);
    expect(screen.getByTestId("sidebar-toggle").getAttribute("aria-expanded")).toBe("false");
    await screen.findByTestId("notice-bell");
    for (const label of ["Диалог", "Файлы", "Папки", "Журнал", "Уведомления", "Каналы уведомлений", "Пространства"]) {
      const button = screen.getByRole("button", { name: label });
      expect(button.getAttribute("title")).toBe(label);
      expect(button.querySelector("svg")).toBeTruthy();
      expect(button.textContent).toBe("");
    }
    expect(screen.queryByTestId("theme-toggle")).toBeNull();
    fireEvent.click(screen.getByTestId("user-settings"));
    fireEvent.click(screen.getByRole("button", { name: "Светлая тема" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(screen.getByTestId("input")).toBe(input);
    expect(input.value).toBe("Проверить цифры");
    expect(screen.getByTestId("md-preview-content")).toBe(preview);
    fireEvent.click(screen.getByTestId("md-preview-close"));
    expect(screen.queryByTestId("file-preview-pane")).toBeNull();
    expect(screen.getByTestId("input")).toBe(input);
    cleanup();

    setup();
    expect((await screen.findByTestId("sidebar-toggle")).getAttribute("aria-expanded")).toBe("false");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    fireEvent.click(screen.getByTestId("nav-spaces"));
    expect(screen.getByTestId("sidebar-toggle").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("spaces-nav").closest("[hidden]")).toBeNull();
    fireEvent.click(screen.getByTestId("user-settings"));
    fireEvent.click(screen.getByRole("button", { name: "Тёмная тема" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("открывает документ из карточки в личном чате и оставляет поле ввода доступным", async () => {
    setup();
    fireEvent.click(await screen.findByText("plan.docx"));
    expect((await screen.findByTestId("docx-editor-content")).textContent).toContain("Содержание документа");
    expect(screen.getByTestId("file-preview-pane").classList.contains("w-[60%]")).toBe(true);
    const input = screen.getByTestId("input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Продолжай" } });
    fireEvent.click(screen.getByTestId("md-preview-close"));
    expect(screen.queryByTestId("file-preview-pane")).toBeNull();
    expect(input.value).toBe("Продолжай");
  });

  it("передаёт тему со входа на экран согласования и реагирует на смену в соседнем окне", async () => {
    setup(false);
    fireEvent.click(await screen.findByTestId("theme-toggle"));
    cleanup();
    document.documentElement.className = "dark";
    render(<ApprovalScreen />);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    act(() => {
      localStorage.clear();
      window.dispatchEvent(new StorageEvent("storage", { key: null }));
    });
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("позволяет переключить тему, когда сохранение настроек недоступно", async () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    setup(false);
    fireEvent.click(await screen.findByTestId("theme-toggle"));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});
