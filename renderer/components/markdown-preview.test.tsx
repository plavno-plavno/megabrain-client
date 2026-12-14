import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ArtifactPageMeta, MegabrainApi, UiEvent } from "@/lib/api";
import { PagePreviewOcclusionProvider } from "./page-preview-occlusion";
import { FilePreviewPane } from "./markdown-preview";
import { WorkspaceSearchPalette } from "./workspace-search";

describe("FilePreviewPane (CodeMirror 6 split editor)", () => {
  // jsdom has no layout engine. CodeMirror measures text when it keeps the same view across edits.
  const needsRangeGeometry = typeof Range.prototype.getClientRects !== "function";
  beforeAll(() => {
    if (needsRangeGeometry) {
      Object.defineProperties(Range.prototype, {
        getClientRects: { configurable: true, value: () => [] },
        getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
      });
    }
  });
  afterAll(() => {
    if (needsRangeGeometry) {
      Reflect.deleteProperty(Range.prototype, "getClientRects");
      Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    }
  });

  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("открывает .json с подсветкой CodeMirror 6 в правой 60% панели, форматирует и сохраняет в пространство", async () => {
    const readSpaceText = vi.fn(async () => ({ ok: true as const, value: '{"hello":"world","n":42}' }));
    const writeSpaceText = vi.fn(async (_p: string, content: string, _sid?: string) => ({
      ok: true as const,
      value: {
        path: "artifacts/r/data.json",
        size: content.length,
        mediaType: "application/json; charset=utf-8",
        createdAt: "2026-12-10T10:00:00.000Z",
        author: { user: "user:2" },
      },
    }));
    const onSaved = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readSpaceText, writeSpaceText };

    render(<FilePreviewPane path="artifacts/r/data.json" spaceId="spc_1" canEdit onClose={vi.fn()} onSaved={onSaved} />);

    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("editor-language").textContent).toBe("JSON");

    const editorHost = await screen.findByTestId("code-editor");
    const editorRoot = editorHost.shadowRoot ?? editorHost;
    expect(editorHost.getAttribute("data-language")).toBe("JSON");
    expect(editorHost.getAttribute("data-readonly")).toBe("false");
    const editor = editorRoot.querySelector(".cm-editor");
    expect(editor).toBeTruthy();
    await waitFor(() => expect(editorRoot.querySelector(".tok-string, .tok-propertyName, .tok-number")).toBeTruthy());

    fireEvent.click(screen.getByTestId("editor-format-json"));
    const saveBtn = screen.getByTestId("editor-save-space") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(false);
    expect(editorRoot.querySelector(".cm-editor")).toBe(editor);

    fireEvent.click(saveBtn);
    await waitFor(() =>
      expect(writeSpaceText).toHaveBeenCalledWith("artifacts/r/data.json", '{\n  "hello": "world",\n  "n": 42\n}', "spc_1"),
    );
    expect(await screen.findByTestId("editor-save-status")).toBeTruthy();
    expect(onSaved).toHaveBeenCalled();
  });

  it("переключает .md между предпросмотром и кодом CodeMirror 6 и блокирует редактирование для viewer", async () => {
    const readSpaceText = vi.fn(async () => ({ ok: true as const, value: "# Заголовок\n\nТекст" }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readSpaceText };

    render(<FilePreviewPane path="docs/plan.md" spaceId="spc_1" canEdit={false} onClose={vi.fn()} />);

    expect(await screen.findByTestId("md-preview-content")).toBeTruthy();
    expect(screen.getByTestId("editor-readonly-badge")).toBeTruthy();
    expect(screen.queryByTestId("editor-save-space")).toBeNull();

    fireEvent.click(screen.getByTestId("editor-mode-edit"));
    const editorHost = await screen.findByTestId("code-editor");
    const editorRoot = editorHost.shadowRoot ?? editorHost;
    expect(editorHost.getAttribute("data-language")).toBe("Markdown");
    expect(editorHost.getAttribute("data-readonly")).toBe("true");
    expect(editorRoot.querySelector(".cm-editor")).toBeTruthy();
  });

  it("открывает .txt файл в CodeMirror 6 редакторе без переключения режима", async () => {
    const readSpaceText = vi.fn(async () => ({ ok: true as const, value: "line 1\nline 2" }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readSpaceText };

    render(<FilePreviewPane path="inbox/notes.txt" spaceId="spc_1" canEdit onClose={vi.fn()} />);

    const editorHost = await screen.findByTestId("code-editor");
    const editorRoot = editorHost.shadowRoot ?? editorHost;
    expect(editorHost.getAttribute("data-language")).toBe("Plain Text");
    expect(editorRoot.textContent).toContain("line 1");
    expect(screen.queryByTestId("editor-mode-preview")).toBeNull();
  });
});

describe("FilePreviewPane (HTML isolated split preview)", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  function setupHtmlApi(overrides: Partial<MegabrainApi> = {}) {
    const listeners = new Set<(e: UiEvent) => void>();
    const openPagePreview = vi.fn(async () => ({
      ok: true as const,
      value: { previewId: "p-0123456789abcdef", electronVersion: "45.7.0", sha256: "a".repeat(64), bytes: 2048 },
    }));
    const setPagePreviewBounds = vi.fn(async () => true);
    const setPagePreviewVisible = vi.fn(async () => true);
    const reloadPagePreview = vi.fn(async () => true);
    const focusPagePreview = vi.fn(async () => true);
    const closePagePreview = vi.fn(async () => true);
    const readPageSource = vi.fn(async () => ({
      ok: true as const,
      value: { text: "<!doctype html><html><body><h1>Slide 1</h1></body></html>", bytes: 57, editable: true },
    }));
    const readPageReport = vi.fn(async () => ({
      ok: true as const,
      value: {
        status: "passed_with_warnings" as const,
        kind: "presentation",
        iterations: 2,
        maxIterations: 3,
        build: { electron: "45.7.0", bytes: 2048 },
        checks: { errors: 0, warnings: 1, viewports: [{ name: "desktop", width: 1280, height: 720, pass: true }] },
        behave: { pass: true, passed: 1, failed: 0, scenarios: [{ name: "Next slide", pass: true }] },
        visual: { overall: 4.4, pass: true },
      },
    }));
    const openPageInBrowser = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const saveSpaceFile = vi.fn(async () => ({ ok: true as const, value: true }));
    const writeSpaceText = vi.fn(async (p: string, content: string) => ({
      ok: true as const,
      value: { path: p, size: content.length, mediaType: "text/html; charset=utf-8", createdAt: "2026-12-11T10:00:00Z", author: { user: "user:1" } },
    }));
    const onEvent = vi.fn((l: (e: UiEvent) => void) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    });

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      openPagePreview,
      setPagePreviewBounds,
      setPagePreviewVisible,
      reloadPagePreview,
      focusPagePreview,
      closePagePreview,
      readPageSource,
      readPageReport,
      openPageInBrowser,
      saveSpaceFile,
      writeSpaceText,
      onEvent,
      ...overrides,
    };

    return {
      openPagePreview,
      setPagePreviewBounds,
      setPagePreviewVisible,
      reloadPagePreview,
      focusPagePreview,
      closePagePreview,
      readPageSource,
      readPageReport,
      openPageInBrowser,
      saveSpaceFile,
      writeSpaceText,
      emit: (e: UiEvent) => act(() => listeners.forEach((l) => l(e))),
    };
  }

  const pageMeta = {
    sha256: "a".repeat(64),
    status: "passed_with_warnings" as const,
    electron: "45.7.0",
    reportPath: "artifacts/page-builder/r1/deck.report.json",
    kind: "presentation",
  };

  it("обновляет открытую HTML-страницу только по подтверждённой правке в том же пространстве", async () => {
    const mocks = setupHtmlApi();
    const path = "artifacts/page-builder/r1/deck.html";
    const next = "artifacts/page-builder/r2/deck.html";
    const page = { ...pageMeta, sha256: "b".repeat(64), reportPath: "artifacts/page-builder/r2/deck.report.json", revisionOf: path };
    function Viewer() {
      const [target, setTarget] = useState<{ path: string; page?: ArtifactPageMeta }>({ path, page: pageMeta });
      return <FilePreviewPane {...target} spaceId="spc_1" onClose={vi.fn()}
        onPathChange={(p, meta) => setTarget({ path: p, page: meta })} />;
    }
    render(<Viewer />);
    await waitFor(() => expect(mocks.openPagePreview).toHaveBeenCalledTimes(1));
    const event = (streamKey: string, revisionOf: string, outcome = "ok") => ({
      kind: "dialog", streamKey,
      event: { type: "tool.finished", cursor: "c1", tool: "page.create@1", toolCallId: "page-02", outcome,
        artifact: { path: next, title: "Deck", mediaType: "text/html", page: { ...page, revisionOf } } },
    } as UiEvent);
    mocks.emit(event("space:spc_2:thread:t", path));
    mocks.emit(event("space:spc_1:thread:t", "docs/other.html"));
    mocks.emit(event("space:spc_1:thread:t", path, "failed"));
    expect(mocks.openPagePreview).toHaveBeenCalledTimes(1);
    mocks.emit(event("space:spc_1:thread:t", path));
    await waitFor(() => expect(mocks.openPagePreview).toHaveBeenLastCalledWith({
      path: next, spaceId: "spc_1", expectedSha256: page.sha256, reportPath: page.reportPath,
    }));
    expect(mocks.closePagePreview).toHaveBeenCalledTimes(1);
    expect(mocks.openPagePreview).toHaveBeenCalledTimes(2);
  });

  it("перечитывает документ по тому же пути, сохраняя несохранённые изменения до явного выбора", async () => {
    const readSpaceText = vi.fn(async () => ({ ok: true as const, value: '{"value":1}' }));
    const mocks = setupHtmlApi({ readSpaceText });
    render(<FilePreviewPane path="docs/data.json" onClose={vi.fn()} />);
    await screen.findByTestId("code-editor");
    function publish(id: string) {
      mocks.emit({ kind: "dialog", event: {
        type: "tool.finished", cursor: "c1", toolCallId: id, tool: "space.save_artifact", outcome: "ok",
        artifact: { path: "docs/data.json", title: "Data", mediaType: "application/json" },
      } } as UiEvent);
    }
    publish("a");
    publish("a");
    await waitFor(() => expect(readSpaceText).toHaveBeenCalledTimes(2));
    await screen.findByTestId("code-editor");
    fireEvent.click(screen.getByTestId("editor-format-json"));
    publish("b");
    expect(screen.getByTestId("revision-notice")).toBeTruthy();
    expect(readSpaceText).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Загрузить последнюю" }));
    await waitFor(() => expect(readSpaceText).toHaveBeenCalledTimes(3));
  });

  it("html-page-preview: Открытие HTML-предпросмотра в правой сплит-панели и Встроенный отчёт проверки без модального окна", async () => {
    const mocks = setupHtmlApi();
    const { container } = render(
      <div className="flex h-full">
        <div className="flex-1" data-testid="left-chat">
          Чат слева
        </div>
        <FilePreviewPane path="artifacts/page-builder/r1/deck.html" spaceId="spc_1" page={pageMeta} onClose={vi.fn()} />
      </div>,
    );

    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.getByTestId("left-chat")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector(".fixed.inset-0")).toBeNull();

    await waitFor(() =>
      expect(mocks.openPagePreview).toHaveBeenCalledWith({
        path: "artifacts/page-builder/r1/deck.html",
        spaceId: "spc_1",
        expectedSha256: pageMeta.sha256,
        reportPath: pageMeta.reportPath,
      }),
    );

    expect(screen.getByTestId("html-status-badge").dataset.status).toBe("passed_with_warnings");

    // Switch to inline Report view inside the same 60% right split pane (no dialog / modal).
    fireEvent.click(screen.getByTestId("html-mode-report"));
    expect(await screen.findByTestId("page-report-view")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector(".fixed.inset-0")).toBeNull();
    await waitFor(() =>
      expect(mocks.setPagePreviewVisible).toHaveBeenCalledWith({ previewId: "p-0123456789abcdef", visible: false }),
    );
  });

  it("html-page-preview: Переключение между живым просмотром и исходным кодом", async () => {
    const mocks = setupHtmlApi();
    render(<FilePreviewPane path="artifacts/page-builder/r1/deck.html" page={pageMeta} canEdit onClose={vi.fn()} />);

    await waitFor(() => expect(mocks.openPagePreview).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("html-mode-source"));

    const editorHost = await screen.findByTestId("code-editor");
    expect(editorHost.getAttribute("data-language")).toBe("HTML");
    // Verified artifact source stays strictly read-only even when canEdit is true.
    expect(editorHost.getAttribute("data-readonly")).toBe("true");
    expect(screen.queryByTestId("editor-save-space")).toBeNull();

    // Switching back restores live preview visibility.
    fireEvent.click(screen.getByTestId("html-mode-preview"));
    await waitFor(() =>
      expect(mocks.setPagePreviewVisible).toHaveBeenLastCalledWith({ previewId: "p-0123456789abcdef", visible: true }),
    );
  });

  it("html-page-preview: Недоступный или повреждённый .report.json не ломает предпросмотр", async () => {
    setupHtmlApi({
      readPageReport: vi.fn(async () => ({ ok: false as const, error: { code: "invalid_report", message: "corrupted" } })),
    });
    render(<FilePreviewPane path="artifacts/page-builder/r1/deck.html" page={pageMeta} onClose={vi.fn()} />);

    expect(await screen.findByTestId("html-preview-host")).toBeTruthy();
    fireEvent.click(screen.getByTestId("html-mode-report"));
    expect(await screen.findByTestId("page-report-error")).toBeTruthy();

    // Preview and Source still work fine.
    fireEvent.click(screen.getByTestId("html-mode-source"));
    expect(await screen.findByTestId("code-editor")).toBeTruthy();
    fireEvent.click(screen.getByTestId("html-mode-preview"));
    expect(await screen.findByTestId("html-preview-host")).toBeTruthy();
  });

  it("html-page-preview: Совпадение версии Electron артефакта и клиента и Несовпадение версии Electron показывает неблокирующее предупреждение", async () => {
    setupHtmlApi();
    const { rerender } = render(<FilePreviewPane path="artifacts/page-builder/r1/deck.html" page={pageMeta} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("html-preview-host").dataset.previewId).toBe("p-0123456789abcdef"));
    expect(screen.queryByTestId("html-electron-mismatch-banner")).toBeNull();

    // Mismatched artifact.page.electron shows non-blocking amber warning banner with both versions.
    rerender(
      <FilePreviewPane
        path="artifacts/page-builder/r1/deck.html"
        page={{ ...pageMeta, electron: "45.6.1" }}
        onClose={vi.fn()}
      />,
    );
    const banner = await screen.findByTestId("html-electron-mismatch-banner");
    expect(banner.textContent).toContain("45.6.1");
    expect(banner.textContent).toContain("45.7.0");
    // Mode switching stays unblocked.
    fireEvent.click(screen.getByTestId("html-mode-source"));
    expect(await screen.findByTestId("code-editor")).toBeTruthy();
  });

  it("html-page-preview: Сохранение автономного HTML на диск и Открытие в системном браузере требует явного подтверждения", async () => {
    const mocks = setupHtmlApi();
    const onSave = vi.fn();
    render(<FilePreviewPane path="artifacts/page-builder/r1/deck.html" spaceId="spc_1" page={pageMeta} onClose={vi.fn()} onSave={onSave} />);
    await waitFor(() => expect(mocks.openPagePreview).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("html-preview-save"));
    expect(onSave).toHaveBeenCalledTimes(1);

    // Clicking "Open in browser" reveals inline warning bar without opening immediately.
    fireEvent.click(screen.getByTestId("html-preview-open-browser"));
    expect(await screen.findByTestId("html-browser-confirm")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.openPageInBrowser).not.toHaveBeenCalled();

    // Cancel dismisses warning without calling openPageInBrowser.
    fireEvent.click(screen.getByTestId("html-browser-confirm-cancel"));
    expect(screen.queryByTestId("html-browser-confirm")).toBeNull();
    expect(mocks.openPageInBrowser).not.toHaveBeenCalled();

    // Confirm calls openPageInBrowser with confirmed: true.
    fireEvent.click(screen.getByTestId("html-preview-open-browser"));
    fireEvent.click(await screen.findByTestId("html-browser-confirm-yes"));
    await waitFor(() =>
      expect(mocks.openPageInBrowser).toHaveBeenCalledWith({
        path: "artifacts/page-builder/r1/deck.html",
        spaceId: "spc_1",
        confirmed: true,
      }),
    );
  });

  it("html-page-preview: Передача клавиш управления презентацией и интерактивными элементами внутрь страницы и Закрытие по необработанному Esc при сохранении перехвата страницей", async () => {
    const mocks = setupHtmlApi();
    const onClose = vi.fn();
    render(<FilePreviewPane path="artifacts/page-builder/r1/deck.html" page={pageMeta} onClose={onClose} />);
    await waitFor(() => expect(screen.getByTestId("html-preview-host").dataset.previewId).toBe("p-0123456789abcdef"));

    // Clicking or focusing the live preview host delegates keyboard focus to WebContentsView.
    fireEvent.click(screen.getByTestId("html-preview-host"));
    expect(mocks.focusPagePreview).toHaveBeenCalledWith("p-0123456789abcdef");

    // Main-process unconsumed Escape event closes the preview pane.
    mocks.emit({ kind: "pagePreview.escape", previewId: "p-0123456789abcdef" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("html-page-preview: Скрытие нативного слоя при смене режима или открытии модального окна интерфейса", async () => {
    const mocks = setupHtmlApi();
    render(
      <PagePreviewOcclusionProvider>
        <FilePreviewPane path="artifacts/page-builder/r1/deck.html" page={pageMeta} onClose={vi.fn()} />
      </PagePreviewOcclusionProvider>,
    );
    await waitFor(() =>
      expect(mocks.setPagePreviewVisible).toHaveBeenLastCalledWith({ previewId: "p-0123456789abcdef", visible: true }),
    );

    // Opening a DOM modal hides the native WebContentsView immediately via MutationObserver.
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.appendChild(modal);
    await waitFor(() =>
      expect(mocks.setPagePreviewVisible).toHaveBeenLastCalledWith({ previewId: "p-0123456789abcdef", visible: false }),
    );

    // Closing the modal restores native WebContentsView visibility.
    modal.remove();
    await waitFor(() =>
      expect(mocks.setPagePreviewVisible).toHaveBeenLastCalledWith({ previewId: "p-0123456789abcdef", visible: true }),
    );
  });

  it("показывает экран восстановления при зависании/падении и вызывает перезагрузку или переход к коду", async () => {
    const mocks = setupHtmlApi();
    render(<FilePreviewPane path="artifacts/page-builder/r1/deck.html" page={pageMeta} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("html-preview-host").dataset.previewId).toBe("p-0123456789abcdef"));

    mocks.emit({ kind: "pagePreview.state", previewId: "p-0123456789abcdef", state: "hung", reason: "unresponsive" });
    expect(await screen.findByTestId("html-preview-recovery")).toBeTruthy();

    fireEvent.click(screen.getByTestId("html-recovery-reload"));
    expect(mocks.reloadPagePreview).toHaveBeenCalledWith("p-0123456789abcdef");

    mocks.emit({ kind: "pagePreview.state", previewId: "p-0123456789abcdef", state: "crashed", reason: "oom" });
    fireEvent.click(await screen.findByTestId("html-recovery-source"));
    expect(await screen.findByTestId("code-editor")).toBeTruthy();
  });

  it("html-page-preview: Открытие обычного HTML-файла из раздела Файлы или вложений и Редактирование неартефактного HTML-файла в режиме кода с учётом роли", async () => {
    const mocks = setupHtmlApi();
    const { rerender } = render(<FilePreviewPane path="docs/draft.html" spaceId="spc_1" canEdit onClose={vi.fn()} />);

    await waitFor(() => expect(mocks.openPagePreview).toHaveBeenCalledWith({ path: "docs/draft.html", spaceId: "spc_1" }));
    expect(screen.queryByTestId("html-status-badge")).toBeNull();
    expect(screen.queryByTestId("html-mode-report")).toBeNull();

    fireEvent.click(screen.getByTestId("html-mode-source"));
    const editorHost = await screen.findByTestId("code-editor");
    expect(editorHost.getAttribute("data-readonly")).toBe("false");
    expect(screen.getByTestId("editor-save-space")).toBeTruthy();

    // Viewer role locks editing and hides Save button.
    rerender(<FilePreviewPane path="docs/draft.html" spaceId="spc_1" canEdit={false} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("code-editor").getAttribute("data-readonly")).toBe("true"));
    expect(screen.queryByTestId("editor-save-space")).toBeNull();
    expect(screen.getByTestId("editor-readonly-badge")).toBeTruthy();
  });

  it("html-page-preview: Закрытие предпросмотра возвращает полную ширину левой панели", async () => {
    const mocks = setupHtmlApi();
    const onClose = vi.fn();
    const { unmount } = render(<FilePreviewPane path="artifacts/page-builder/r1/deck.html" page={pageMeta} onClose={onClose} />);
    await waitFor(() => expect(mocks.openPagePreview).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("md-preview-close"));
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
    expect(mocks.closePagePreview).toHaveBeenCalledWith("p-0123456789abcdef");
  });

  it("workspace-search-ui: Закрытие палитры по Escape сохраняет открытый предпросмотр файла", async () => {
    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpaceText: async () => ({ ok: true, value: "# Документ\n\nТекст документа" }),
      onEvent: () => () => undefined,
    };
    const onPreviewClose = vi.fn();
    function Harness() {
      const [searchOpen, setSearchOpen] = useState(true);
      return (
        <PagePreviewOcclusionProvider>
          <FilePreviewPane path="docs/notes.md" onClose={onPreviewClose} />
          <WorkspaceSearchPalette open={searchOpen} online onClose={() => setSearchOpen(false)} onSelect={vi.fn()} />
        </PagePreviewOcclusionProvider>
      );
    }

    render(<Harness />);
    expect(await screen.findByTestId("md-preview-content")).toBeTruthy();
    expect(screen.getByTestId("workspace-search-dialog")).toBeTruthy();

    // Pressing Escape closes ONLY the search palette; Markdown preview remains open
    fireEvent.keyDown(screen.getByTestId("workspace-search-input"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("workspace-search-dialog")).toBeNull());
    expect(onPreviewClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("file-preview-pane")).toBeTruthy();

    // Subsequent Escape without palette closes the preview pane as usual (after MutationObserver microtask flushes)
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onPreviewClose).toHaveBeenCalledTimes(1);
  });

  it("подсвечивает поисковый запрос в кодовом редакторе CodeMirror и текстовом предпросмотре документа", async () => {
    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpaceText: async () => ({ ok: true, value: 'export const label = "Кварц";\n' }),
      readSpacePreview: async () => ({ ok: true, value: { kind: "document", text: "Параграф про Кварц в PDF" } }),
      onEvent: () => () => undefined,
    };

    const { unmount } = render(<FilePreviewPane path="docs/app.ts" highlightQuery="Кварц" onClose={vi.fn()} />);
    const editor = await screen.findByTestId("code-editor");
    expect(editor.dataset.highlightQuery).toBe("Кварц");
    expect(screen.getByTestId("file-preview-pane").className).toContain("w-[60%]");
    unmount();

    render(<FilePreviewPane path="docs/spec.pdf" highlightQuery="Кварц" onClose={vi.fn()} />);
    const docPre = await screen.findByTestId("document-preview");
    const mark = docPre.querySelector('mark[data-search-match="true"]');
    expect(mark?.textContent).toBe("Кварц");
  });

  it("открывает .docx в FilePreviewPane через ленивый DocxEditorPane в правой 60% сплит-панели с подсветкой", async () => {
    const readDocx = vi.fn(async () => ({
      ok: true as const,
      value: {
        blueprint: {
          version: 1 as const,
          meta: { title: "Договор" },
          page: { size: "A4" as const, orientation: "portrait" as const, margins: "normal" as const },
          headerFooter: {},
          theme: "corporate" as const,
          blocks: [{ id: "b_1", type: "paragraph" as const, runs: [{ text: "Условие Кварц в договоре." }] }],
        },
        sha256: "a".repeat(64),
        fidelity: "lossless" as const,
        warnings: [],
        wordCount: 4,
        sectionsCount: 0,
        estimatedPages: 1,
        size: 1024,
      },
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, onEvent: () => () => undefined };

    render(<FilePreviewPane path="docs/contract.docx" highlightQuery="Кварц" onClose={vi.fn()} />);
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-docx-editor")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    const sheet = await screen.findByTestId("docx-sheet");
    await waitFor(() => {
      const match = sheet.querySelector('[data-search-match="true"]');
      expect(match?.textContent).toBe("Кварц");
    });
  });
});
