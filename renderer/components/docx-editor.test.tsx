import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCsp } from "../../src/main/csp";
import { DocBlueprint, type DocxReadResult, type DocxWriteResult } from "../../src/shared/docx";
import type { MegabrainApi, UiEvent } from "@/lib/api";
import { I18nProvider } from "@/lib/i18n";
import { DocxEditorPane } from "./docx-editor";
import * as docxBridge from "./docx-blueprint-tiptap";
import { PagePreviewOcclusionProvider, usePagePreviewOcclude } from "./page-preview-occlusion";

const SHA_V1 = "1".repeat(64);
const SHA_V2 = "2".repeat(64);
const TINY_PNG_BYTES = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

function makeBlueprint(overrides: Partial<DocBlueprint> = {}): DocBlueprint {
  return DocBlueprint.parse({
    version: 1,
    meta: { title: "Квартальный отчёт" },
    page: { size: "A4", orientation: "portrait", margins: "normal" },
    headerFooter: { headerText: "Отчёт Q4", footerText: "Стр. {page} из {pages}", showPageNumbers: true },
    theme: "corporate",
    blocks: [
      { id: "b_1", type: "heading", level: 1, runs: [{ text: "Введение" }] },
      { id: "b_2", type: "paragraph", runs: [{ text: "Ключевой абзац документа." }] },
      { id: "b_3", type: "heading", level: 2, runs: [{ text: "Финансовые итоги" }] },
      { id: "b_4", type: "paragraph", runs: [{ text: "Выручка выросла на 25%." }] },
      { id: "b_5", type: "heading", level: 3, runs: [{ text: "Детализация" }] },
    ],
    ...overrides,
  });
}

function makeReadResult(overrides: Partial<DocxReadResult> = {}): DocxReadResult {
  return {
    blueprint: makeBlueprint(),
    sha256: SHA_V1,
    fidelity: "lossless",
    warnings: [],
    wordCount: 10,
    sectionsCount: 3,
    estimatedPages: 1,
    size: 4096,
    ...overrides,
  };
}

function makeWriteResult(path: string, sha = SHA_V2): DocxWriteResult {
  return {
    file: {
      path,
      size: 4200,
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      createdAt: "2026-12-12T12:00:00Z",
      sha256: sha,
      author: { user: "user:42" },
    },
    sha256: sha,
    wordCount: 12,
    sectionsCount: 3,
    estimatedPages: 1,
  };
}

function OcclusionGate({ active }: { active: boolean }) {
  usePagePreviewOcclude(active);
  return null;
}

describe("DocxEditorPane: встроенный редактор Word в 60% сплит-панели (3.2)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("обновляет Word после doc.edit и показывает конфликт при локальных изменениях", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    let emit!: (event: UiEvent) => void;
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      readDocx, onEvent: (listener) => { emit = listener; return () => undefined; },
    };
    const publish = (id: string) => act(() => emit({ kind: "dialog", event: {
      type: "tool.finished", cursor: "c1", tool: "doc.edit@1", toolCallId: id, outcome: "ok",
      artifact: { path: "docs/report.docx", title: "Report", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
    } } as UiEvent));
    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");
    publish("word-1");
    await waitFor(() => expect(readDocx).toHaveBeenCalledTimes(2));
    await screen.findByTestId("docx-sheet");
    fireEvent.click(screen.getByTestId("docx-page-setup-toggle"));
    fireEvent.change(screen.getByTestId("docx-page-size"), { target: { value: "Letter" } });
    await screen.findByTestId("docx-dirty-badge");
    publish("word-2");
    expect(screen.getByTestId("docx-conflict-reload")).toBeTruthy();
    expect(readDocx).toHaveBeenCalledTimes(2);
    expect((screen.getByTestId("docx-page-size") as HTMLSelectElement).value).toBe("Letter");
  });

  it("docx-editor-ui: Отсутствие модальных окон и восстановление ширины левой панели при закрытии", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx };
    const onClose = vi.fn();

    render(
      <div className="flex h-full">
        <div className="flex-1" data-testid="left-pane">
          Левая панель
        </div>
        <DocxEditorPane path="docs/report.docx" onClose={onClose} />
      </div>,
    );

    const pane = await screen.findByTestId("file-preview-pane");
    await screen.findByTestId("docx-sheet");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-docx-editor")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".fixed.inset-0")).toBeNull();
    expect(screen.getByTestId("left-pane")).toBeTruthy();

    fireEvent.click(screen.getByTestId("md-preview-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("docx-editor-ui: Закрытие редактора по Escape с учётом перекрывающих палитр", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx };
    const onClose = vi.fn();

    const { rerender } = render(
      <PagePreviewOcclusionProvider>
        <OcclusionGate active={true} />
        <DocxEditorPane path="docs/report.docx" onClose={onClose} />
      </PagePreviewOcclusionProvider>,
    );
    await screen.findByTestId("docx-sheet");

    // While occluded (e.g. search palette open), Escape does NOT close editor
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    // When occlusion is cleared, Escape closes editor
    rerender(
      <PagePreviewOcclusionProvider>
        <OcclusionGate active={false} />
        <DocxEditorPane path="docs/report.docx" onClose={onClose} />
      </PagePreviewOcclusionProvider>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("docx-editor-ui: Работа редактора без встроенных стилей и без изменения строгой CSP", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx };

    const { container } = render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    // Apply formatting, alignment, highlight, table, callout, page setup
    fireEvent.click(screen.getByTestId("docx-btn-align-center"));
    fireEvent.click(screen.getByTestId("docx-btn-highlight"));
    fireEvent.click(screen.getByTestId("docx-btn-insert-table"));
    fireEvent.click(screen.getByTestId("docx-page-setup-toggle"));
    fireEvent.change(screen.getByTestId("docx-page-size"), { target: { value: "Letter" } });

    // Zero inline style attributes and zero injected <style> tags
    expect(container.querySelectorAll("[style]").length).toBe(0);
    expect(document.head.querySelectorAll("style[data-tiptap-style]").length).toBe(0);

    // Verify src/main/csp.ts retains strict style-src 'self'
    const csp = buildCsp([]);
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain("unsafe-inline");
  });

  it("docx-editor-ui: Настройка формата страницы, ориентации, полей и темы оформления листа", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    const writeDocx = vi.fn(async (req: { path: string; blueprint: DocBlueprint }) => ({
      ok: true as const,
      value: makeWriteResult(req.path),
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    const sheet = await screen.findByTestId("docx-sheet");
    expect(sheet.className).toContain("docx-size-a4");
    expect(sheet.className).toContain("docx-orient-portrait");
    expect(sheet.className).toContain("docx-margins-normal");
    expect(sheet.className).toContain("docx-theme-corporate");

    fireEvent.click(screen.getByTestId("docx-page-setup-toggle"));
    fireEvent.change(screen.getByTestId("docx-page-size"), { target: { value: "Letter" } });
    fireEvent.change(screen.getByTestId("docx-page-orientation"), { target: { value: "landscape" } });
    fireEvent.change(screen.getByTestId("docx-page-margins"), { target: { value: "wide" } });
    fireEvent.change(screen.getByTestId("docx-page-theme"), { target: { value: "legal" } });

    expect(sheet.className).toContain("docx-size-letter");
    expect(sheet.className).toContain("docx-orient-landscape");
    expect(sheet.className).toContain("docx-margins-wide");
    expect(sheet.className).toContain("docx-theme-legal");

    fireEvent.click(screen.getByTestId("docx-save"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(1));
    const savedBp = writeDocx.mock.calls[0]![0]!.blueprint;
    expect(savedBp.page).toEqual({ size: "Letter", orientation: "landscape", margins: "wide" });
    expect(savedBp.theme).toBe("legal");
  });

  it("docx-editor-ui: Редактирование колонтитулов с подстановкой номеров страниц и разрывами страниц", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    const writeDocx = vi.fn(async (req: { path: string; blueprint: DocBlueprint }) => ({
      ok: true as const,
      value: makeWriteResult(req.path),
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    fireEvent.change(screen.getByTestId("docx-header-input"), { target: { value: "Новый верхний колонтитул" } });
    fireEvent.change(screen.getByTestId("docx-footer-input"), { target: { value: "Лист {page} / {pages}" } });
    fireEvent.click(screen.getByTestId("docx-btn-page-break"));

    expect(screen.getByTestId("docx-page-break")).toBeTruthy();

    fireEvent.click(screen.getByTestId("docx-save"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(1));
    const savedBp = writeDocx.mock.calls[0]![0]!.blueprint;
    expect(savedBp.headerFooter.headerText).toBe("Новый верхний колонтитул");
    expect(savedBp.headerFooter.footerText).toBe("Лист {page} / {pages}");
    expect(savedBp.blocks.some((b) => b.type === "pageBreak")).toBe(true);
  });

  it("docx-editor-ui: Навигация по сворачиваемой структуре заголовков H1-H3 и счётчик статистики", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx };
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    expect(screen.queryByTestId("docx-outline")).toBeNull();
    fireEvent.click(screen.getByTestId("docx-outline-toggle"));
    const items = screen.getAllByTestId("docx-outline-item");
    expect(items.map((x) => x.textContent)).toEqual(["Введение", "Финансовые итоги", "Детализация"]);

    fireEvent.click(items[1]!);
    expect(scrollSpy).toHaveBeenCalledWith({ block: "center" });

    // Collapse & expand outline
    fireEvent.click(screen.getByTestId("docx-outline-toggle"));
    expect(screen.queryByTestId("docx-outline")).toBeNull();
    fireEvent.click(screen.getByTestId("docx-outline-toggle"));
    expect(screen.getByTestId("docx-outline")).toBeTruthy();

    // Bottom stats bar
    expect(screen.getByTestId("docx-stat-words").textContent).toMatch(/\d+/);
    expect(screen.getByTestId("docx-stat-chars").textContent).toMatch(/\d+/);
    expect(screen.getByTestId("docx-stat-pages").textContent).toMatch(/\d+/);
  });

  it("docx-editor-ui: Форматирование текста, заголовков, выравнивания и списков с отменой действий", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx };

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    fireEvent.change(screen.getByTestId("docx-block-style"), { target: { value: "h2" } });
    fireEvent.click(screen.getByTestId("docx-btn-bold"));
    fireEvent.click(screen.getByTestId("docx-btn-italic"));
    fireEvent.click(screen.getByTestId("docx-btn-underline"));
    fireEvent.click(screen.getByTestId("docx-btn-strike"));
    fireEvent.click(screen.getByTestId("docx-btn-code"));
    fireEvent.click(screen.getByTestId("docx-btn-highlight"));
    fireEvent.click(screen.getByTestId("docx-btn-align-right"));
    fireEvent.click(screen.getByTestId("docx-btn-bullet-list"));
    fireEvent.click(screen.getByTestId("docx-btn-ordered-list"));
    fireEvent.click(screen.getByTestId("docx-btn-task-list"));

    // Unsafe link rejected, safe link accepted
    fireEvent.click(screen.getByTestId("docx-btn-link"));
    fireEvent.change(screen.getByTestId("docx-link-input"), { target: { value: "javascript:alert(1)" } });
    fireEvent.click(screen.getByTestId("docx-link-apply"));
    expect(screen.getByTestId("docx-link-error")).toBeTruthy();
    fireEvent.change(screen.getByTestId("docx-link-input"), { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByTestId("docx-link-apply"));
    expect(screen.queryByTestId("docx-link-bar")).toBeNull();

    // Undo / Redo buttons active and callable
    expect((screen.getByTestId("docx-btn-undo") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("docx-btn-undo"));
    fireEvent.click(screen.getByTestId("docx-btn-redo"));
  });

  it("docx-editor-ui: Редактирование таблиц, выносок Callout, цитат, кода, оглавления и изображений", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    const writeDocx = vi.fn(async (req: { path: string; blueprint: DocBlueprint }) => ({
      ok: true as const,
      value: makeWriteResult(req.path),
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    // Insert table & manipulate rows/cols/header
    fireEvent.click(screen.getByTestId("docx-btn-insert-table"));
    await waitFor(() => expect(screen.getByTestId("docx-btn-table-add-row")).toBeTruthy());
    fireEvent.click(screen.getByTestId("docx-btn-table-add-row"));
    fireEvent.click(screen.getByTestId("docx-btn-table-add-col"));
    fireEvent.click(screen.getByTestId("docx-btn-table-toggle-header"));

    // Insert Callout (warning)
    fireEvent.click(screen.getByTestId("docx-btn-callout"));
    fireEvent.change(screen.getByTestId("docx-callout-tone"), { target: { value: "warning" } });
    fireEvent.change(screen.getByTestId("docx-callout-title"), { target: { value: "Риск" } });
    fireEvent.click(screen.getByTestId("docx-callout-insert"));
    expect(screen.getByTestId("docx-callout")).toBeTruthy();

    // Blockquote, code block, TOC
    fireEvent.click(screen.getByTestId("docx-btn-blockquote"));
    fireEvent.click(screen.getByTestId("docx-btn-code-block"));
    fireEvent.click(screen.getByTestId("docx-btn-toc"));
    expect(screen.getByTestId("docx-toc-block")).toBeTruthy();

    // Reject SVG image, accept PNG image
    const fileInput = screen.getByTestId("docx-image-input") as HTMLInputElement;
    const svgFile = new File(["<svg/>"], "bad.svg", { type: "image/svg+xml" });
    fireEvent.change(fileInput, { target: { files: [svgFile] } });
    expect(screen.getByTestId("docx-image-error")).toBeTruthy();

    const pngFile = new File([TINY_PNG_BYTES], "chart.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [pngFile] } });
    await waitFor(() => expect(screen.getByTestId("docx-image-block")).toBeTruthy());

    fireEvent.click(screen.getByTestId("docx-save"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(1));
    const types = new Set(writeDocx.mock.calls[0]![0]!.blueprint.blocks.map((b) => b.type));
    expect(types.has("table")).toBe(true);
    expect(types.has("callout")).toBe(true);
    expect(types.has("toc")).toBe(true);
    expect(types.has("image")).toBe(true);
  });

  it("docx-editor-ui: Режим только для чтения для роли наблюдателя в совместном пространстве", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx };

    render(<DocxEditorPane path="docs/report.docx" spaceId="spc_1" canEdit={false} onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    expect(screen.getByTestId("editor-readonly-badge").textContent).toContain("Только чтение");
    expect(screen.queryByTestId("docx-toolbar")).toBeNull();
    expect(screen.queryByTestId("docx-save")).toBeNull();
    expect(screen.queryByTestId("docx-header-input")).toBeNull();
    expect(screen.queryByTestId("docx-footer-input")).toBeNull();
    expect(screen.queryByTestId("docx-page-setup-toggle")).toBeNull();
    expect(screen.queryByTestId("docx-revise-with-agent")).toBeNull();
    // Download & print remain available for viewer
    expect(screen.getByTestId("docx-download")).toBeTruthy();
    expect(screen.getByTestId("docx-print")).toBeTruthy();
  });

  it("docx-editor-ui: Сохранение редактируемого документа в docs на месте по кнопке и Cmd или Ctrl и S", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    const writeDocx = vi.fn(async (req: { path: string; expectedSha256?: string }) => ({
      ok: true as const,
      value: makeWriteResult(req.path, SHA_V2),
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    fireEvent.change(screen.getByTestId("docx-header-input"), { target: { value: "Правка 1" } });
    expect(screen.getByTestId("docx-dirty-badge")).toBeTruthy();

    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(1));
    expect(writeDocx).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "docs/report.docx",
        expectedSha256: SHA_V1,
      }),
    );
    expect(screen.getByTestId("docx-save-status").textContent).toContain("Сохранено");
    expect(screen.queryByTestId("docx-dirty-badge")).toBeNull();

    // Next save sends updated sha256 (SHA_V2)
    fireEvent.change(screen.getByTestId("docx-header-input"), { target: { value: "Правка 2" } });
    fireEvent.click(screen.getByTestId("docx-save"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(2));
    expect(writeDocx.mock.calls[1]![0]!.expectedSha256).toBe(SHA_V2);
  });

  it("docx-editor-ui: Сохранение агентного артефакта в docs по умолчанию с опцией сохранения на месте", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    const writeDocx = vi.fn(async (req: { path: string }) => ({
      ok: true as const,
      value: makeWriteResult(req.path),
    }));
    const onPathChange = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    const { rerender } = render(
      <DocxEditorPane path="artifacts/harness/run1/summary.docx" onClose={vi.fn()} onPathChange={onPathChange} />,
    );
    await screen.findByTestId("docx-sheet");

    // Primary button is "Сохранить в docs/", secondary is "Сохранить на месте"
    expect(screen.getByTestId("docx-save-to-docs")).toBeTruthy();
    expect(screen.getByTestId("docx-save-in-place")).toBeTruthy();

    // First test "Save in place" after edit
    fireEvent.change(screen.getByTestId("docx-header-input"), { target: { value: "Правка артефакта" } });
    fireEvent.click(screen.getByTestId("docx-save-in-place"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(1));
    expect(writeDocx.mock.calls[0]![0]!.path).toBe("artifacts/harness/run1/summary.docx");

    // Now test primary "Сохранить в docs/" -> writes docs/summary.docx and switches activePath
    fireEvent.click(screen.getByTestId("docx-save-to-docs"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(2));
    expect(writeDocx.mock.calls[1]![0]!.path).toBe("docs/summary.docx");
    expect(onPathChange).toHaveBeenCalledWith("docs/summary.docx");
    expect(screen.getByTestId("md-preview-path").textContent).toBe("docs/summary.docx");
    rerender(<DocxEditorPane path="docs/summary.docx" onClose={vi.fn()} onPathChange={onPathChange} />);
  });

  it("docx-editor-ui: Встроенная защита от потери несохранённых изменений при закрытии или смене файла", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    const writeDocx = vi.fn(async (req: { path: string }) => ({
      ok: true as const,
      value: makeWriteResult(req.path),
    }));
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    const onClose = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    const { rerender } = render(<DocxEditorPane path="docs/first.docx" onClose={onClose} />);
    await screen.findByTestId("docx-sheet");

    fireEvent.change(screen.getByTestId("docx-header-input"), { target: { value: "Несохранённая правка" } });

    // Close attempt triggers inline guard, NOT window.confirm
    fireEvent.click(screen.getByTestId("md-preview-close"));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("docx-unsaved-guard")).toBeTruthy();

    // Cancel keeps editing
    fireEvent.click(screen.getByTestId("docx-unsaved-cancel"));
    expect(screen.queryByTestId("docx-unsaved-guard")).toBeNull();
    expect((screen.getByTestId("docx-header-input") as HTMLInputElement).value).toBe("Несохранённая правка");

    // Switching path prop while dirty triggers inline guard too
    rerender(<DocxEditorPane path="docs/second.docx" onClose={onClose} />);
    expect(screen.getByTestId("docx-unsaved-guard")).toBeTruthy();
    fireEvent.click(screen.getByTestId("docx-unsaved-discard"));
    await waitFor(() => expect(readDocx).toHaveBeenCalledWith("docs/second.docx", undefined));

    // Escape while dirty shows guard -> Save saves and closes
    fireEvent.change(screen.getByTestId("docx-header-input"), { target: { value: "Сохранить перед выходом" } });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("docx-unsaved-guard")).toBeTruthy();
    fireEvent.click(screen.getByTestId("docx-unsaved-save"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(writeDocx).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("docx-editor-ui: Предупреждение при импорте внешнего DOCX и сохранение редактируемой копии", async () => {
    const readDocx = vi.fn(async () => ({
      ok: true as const,
      value: makeReadResult({ fidelity: "imported", warnings: ["comments", "track_changes", "macros"] }),
    }));
    const writeDocx = vi.fn(async (req: { path: string }) => ({
      ok: true as const,
      value: makeWriteResult(req.path),
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    render(<DocxEditorPane path="inbox/external.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    const banner = screen.getByTestId("docx-import-warning-banner");
    expect(banner).toBeTruthy();
    const list = screen.getByTestId("docx-import-warnings-list");
    expect(list.querySelector('[data-warning="comments"]')).toBeTruthy();
    expect(list.querySelector('[data-warning="track_changes"]')).toBeTruthy();
    expect(list.querySelector('[data-warning="macros"]')).toBeTruthy();

    // Save as copy writes docs/external-edited.docx without touching inbox/external.docx
    fireEvent.click(screen.getByTestId("docx-import-save-copy"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(1));
    expect(writeDocx.mock.calls[0]![0]!.path).toBe("docs/external-edited.docx");
    expect(screen.getByTestId("md-preview-path").textContent).toBe("docs/external-edited.docx");
    expect(screen.queryByTestId("docx-import-warning-banner")).toBeNull();
  });

  it("docx-editor-ui: Загрузка актуальной версии или сохранение копии при конфликте версий", async () => {
    let version = 1;
    const readDocx = vi.fn(async () => ({
      ok: true as const,
      value: makeReadResult({
        sha256: version === 1 ? SHA_V1 : SHA_V2,
        blueprint: makeBlueprint({ headerFooter: { headerText: version === 1 ? "Версия 1" : "Серверная версия 2" } }),
      }),
    }));
    const writeDocx = vi.fn(async (req: { path: string; expectedSha256?: string }) => {
      if (req.expectedSha256 === SHA_V1) {
        return { ok: false as const, error: { code: "conflict", message: "stale sha256" } };
      }
      return { ok: true as const, value: makeWriteResult(req.path, SHA_V2) };
    });
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    fireEvent.change(screen.getByTestId("docx-header-input"), { target: { value: "Мои правки" } });
    fireEvent.click(screen.getByTestId("docx-save"));
    await screen.findByTestId("docx-conflict-banner");

    // Local edits preserved in memory
    expect((screen.getByTestId("docx-header-input") as HTMLInputElement).value).toBe("Мои правки");

    // Option 1: Save as copy creates a new docs/ copy without overwriting original
    fireEvent.click(screen.getByTestId("docx-conflict-copy"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(2));
    expect(writeDocx.mock.calls[1]![0]!.path).toMatch(/^docs\/report-copy-.*\.docx$/);
    expect(screen.queryByTestId("docx-conflict-banner")).toBeNull();

    // Trigger conflict again and choose "Загрузить последнюю"
    cleanup();
    version = 1;
    const r2 = render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");
    fireEvent.change(screen.getByTestId("docx-header-input"), { target: { value: "Локальная версия" } });
    version = 2;
    fireEvent.click(screen.getByTestId("docx-save"));
    await screen.findByTestId("docx-conflict-banner");
    fireEvent.click(screen.getByTestId("docx-conflict-reload"));
    await waitFor(() => expect((screen.getByTestId("docx-header-input") as HTMLInputElement).value).toBe("Серверная версия 2"));
    r2.unmount();
  });

  it("docx-editor-ui: Явная перезапись документа пользователем после конфликта версий", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    const writeDocx = vi
      .fn()
      .mockResolvedValueOnce({ ok: false as const, error: { code: "conflict", message: "stale" } })
      .mockResolvedValueOnce({ ok: true as const, value: makeWriteResult("docs/report.docx", SHA_V2) });
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    fireEvent.change(screen.getByTestId("docx-header-input"), { target: { value: "Перезаписать всё" } });
    fireEvent.click(screen.getByTestId("docx-save"));
    await screen.findByTestId("docx-conflict-banner");

    fireEvent.click(screen.getByTestId("docx-conflict-overwrite"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(2));
    // Overwrite sends writeDocx WITHOUT stale expectedSha256
    expect(writeDocx.mock.calls[1]![0]!.expectedSha256).toBeUndefined();
    expect(screen.queryByTestId("docx-conflict-banner")).toBeNull();
    expect(screen.getByTestId("docx-save-status")).toBeTruthy();
  });

  it("docx-editor-ui: Скачивание документа в формате DOCX и печать бумажного листа в PDF", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    const saveSpaceFile = vi.fn(async () => ({ ok: true as const, value: true }));
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => undefined);
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, saveSpaceFile };

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    fireEvent.click(screen.getByTestId("docx-download"));
    expect(saveSpaceFile).toHaveBeenCalledWith("docs/report.docx", undefined);

    fireEvent.click(screen.getByTestId("docx-print"));
    expect(printSpy).toHaveBeenCalledTimes(1);

    // Verify @media print CSS exists in globals.css
    const css = readFileSync(join(process.cwd(), "renderer/app/globals.css"), "utf8");
    expect(css).toContain("@media print");
    expect(css).toContain("break-after: page");
  });

  it("docx-editor-ui: Отображение сплит-панели, панели инструментов и листа документа в режиме RTL", async () => {
    const readDocx = vi.fn(async () => ({ ok: true as const, value: makeReadResult() }));
    const getLanguage = vi.fn(async () => ({ language: "ar" as const, rtl: true }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      readDocx,
      getLanguage,
      onEvent: () => () => undefined,
    };

    document.documentElement.dir = "rtl";
    render(
      <I18nProvider lang="ar">
        <div className="flex h-full rtl:flex-row-reverse">
          <div className="flex-1">المحادثة</div>
          <DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />
        </div>
      </I18nProvider>,
    );

    const pane = await screen.findByTestId("file-preview-pane");
    await screen.findByTestId("docx-sheet");
    expect(pane.className).toContain("border-s");
    expect(screen.getByTestId("docx-header-input").getAttribute("dir")).toBe("auto");
    expect(screen.getByTestId("docx-footer-input").getAttribute("dir")).toBe("auto");
    fireEvent.click(screen.getByTestId("docx-outline-toggle"));
    expect(screen.getByTestId("docx-outline").className).toContain("border-e");
    document.documentElement.dir = "ltr";
  });

  it("client-ui-performance: Ввод текста в DocxEditorPane не запускает tiptapToBlueprint и Zod на каждое нажатие клавиши", async () => {
    // jsdom lacks Range.prototype.getClientRects used by ProseMirror's async scrollToSelection after focus().
    const origGetClientRects = Range.prototype.getClientRects;
    const origGetBoundingClientRect = Range.prototype.getBoundingClientRect;
    Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: function* () {} }) as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
    try {
    const initialResult = makeReadResult();
    const readDocx = vi.fn(async () => ({ ok: true as const, value: initialResult }));
    const writeDocx = vi.fn(async (req: { path: string; blueprint: DocBlueprint }) => ({
      ok: true as const,
      value: makeWriteResult(req.path, SHA_V2),
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readDocx, writeDocx };

    const tiptapSpy = vi.spyOn(docxBridge, "tiptapToBlueprint");
    const zodSpy = vi.spyOn(DocBlueprint, "parse");

    render(<DocxEditorPane path="docs/report.docx" onClose={vi.fn()} />);
    await screen.findByTestId("docx-sheet");

    // Loading a document must not invoke tiptapToBlueprint or DocBlueprint.parse.
    expect(tiptapSpy).toHaveBeenCalledTimes(0);
    expect(zodSpy).toHaveBeenCalledTimes(0);
    expect(screen.queryByTestId("docx-dirty-badge")).toBeNull();

    // Perform 20 consecutive editing transactions directly in the TipTap/ProseMirror document.
    const pmEl = document.querySelector(".ProseMirror");
    expect(pmEl).not.toBeNull();

    // Trigger 20 distinct TipTap/ProseMirror editor updates via toolbar & callout/page-break actions.
    const initialWordsText = screen.getByTestId("docx-stat-words").textContent;
    for (let i = 0; i < 20; i += 1) {
      if (i % 2 === 0) {
        fireEvent.click(screen.getByTestId("docx-btn-bold"));
      } else {
        fireEvent.click(screen.getByTestId("docx-btn-italic"));
      }
      if (i === 5) {
        fireEvent.click(screen.getByTestId("docx-btn-page-break"));
      }
      if (i === 10) {
        fireEvent.click(screen.getByTestId("docx-btn-callout"));
        fireEvent.change(screen.getByTestId("docx-callout-title"), { target: { value: "Итог 20" } });
        fireEvent.click(screen.getByTestId("docx-callout-insert"));
      }
    }

    // Dirty indicator updates synchronously via editor.state.doc.eq(...) without running tiptapToBlueprint or Zod.
    expect(screen.getByTestId("docx-dirty-badge")).toBeTruthy();
    expect(tiptapSpy).toHaveBeenCalledTimes(0);
    expect(zodSpy).toHaveBeenCalledTimes(0);

    // After the 300 ms debounce window, stats & outline recalculate directly from doc.descendants (still 0 blueprint/Zod calls).
    await waitFor(
      () => {
        expect(screen.getByTestId("docx-stat-pages").textContent).toContain("2");
        expect(screen.getByTestId("docx-stat-words").textContent).not.toBe(initialWordsText);
      },
      { timeout: 1_500 },
    );
    expect(tiptapSpy).toHaveBeenCalledTimes(0);
    expect(zodSpy).toHaveBeenCalledTimes(0);

    // Explicit Save triggers tiptapToBlueprint + Zod validation exactly once and writes valid DOCX blueprint.
    fireEvent.click(screen.getByTestId("docx-save"));
    await waitFor(() => expect(writeDocx).toHaveBeenCalledTimes(1));
    expect(tiptapSpy).toHaveBeenCalledTimes(1);
    expect(zodSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("docx-dirty-badge")).toBeNull();
    } finally {
      Range.prototype.getClientRects = origGetClientRects;
      Range.prototype.getBoundingClientRect = origGetBoundingClientRect;
    }
  });
});
