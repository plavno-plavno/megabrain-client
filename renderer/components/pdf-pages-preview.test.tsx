import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextBlocksResponse } from "../../src/shared/context";
import { FilePreviewPane } from "./markdown-preview";
import { PdfPagesPreviewPane } from "./pdf-pages-preview";

afterEach(() => {
  cleanup();
  delete (globalThis as { megabrain?: unknown }).megabrain;
});

const SAMPLE_BLOCKS: ContextBlocksResponse = {
  path: "docs/reglament.pdf",
  mediaType: "application/pdf",
  totalPages: 6,
  blocks: [
    { blockIndex: 0, parentId: "p1", sectionPath: "Page 1", text: "Общие положения регламента скидок.", anchor: { kind: "pdf", page: 1 } },
    { blockIndex: 1, parentId: "p2", sectionPath: "Page 2", text: "Стандартные тарифы до 3%.", anchor: { kind: "pdf", page: 2 } },
    { blockIndex: 2, parentId: "p3", sectionPath: "Page 3", text: "Согласование коммерческим директором.", anchor: { kind: "pdf", page: 3 } },
    {
      blockIndex: 3,
      parentId: "p4",
      sectionPath: "Page 4",
      text: "Скидка свыше 5% требует обязательный акцепт CFO в течение 24 часов.",
      anchor: { kind: "pdf", page: 4 },
    },
    { blockIndex: 4, parentId: "p5", sectionPath: "Page 5", text: "Порядок оформления приложений.", anchor: { kind: "pdf", page: 5 } },
    { blockIndex: 5, parentId: "p6", sectionPath: "Page 6", text: "Заключительные положения.", anchor: { kind: "pdf", page: 6 } },
  ],
};

describe("PdfPagesPreviewPane и якорный PDF-просмотр в FilePreviewPane (3.1, 3.2)", () => {
  it("открывает нужную страницу (стр. 4), подсвечивает цитату <mark> и рендерится строго в w-[60%] без dialog", async () => {
    const readSpaceBlocks = vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_BLOCKS });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpaceBlocks,
      onEvent: () => () => {},
    };

    const onOpenExternal = vi.fn();
    const { container, getByTestId } = render(
      <FilePreviewPane
        path="docs/reglament.pdf"
        spaceId="spc_1"
        anchor={{ kind: "pdf", page: 4, quote: "акцепт CFO" }}
        onClose={() => {}}
        onOpenExternal={onOpenExternal}
      />,
    );

    await waitFor(() => expect(getByTestId("pdf-page-text")).toBeTruthy());

    expect(readSpaceBlocks).toHaveBeenCalledWith("docs/reglament.pdf", "spc_1");
    const pane = getByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-preview-kind")).toBe("pdf");
    expect(pane.getAttribute("data-pdf-page")).toBe("4");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);

    expect(getByTestId("pdf-page-indicator").textContent).toContain("Стр. 4 / 6");
    const mark = container.querySelector('mark[data-search-match="true"]');
    expect(mark?.textContent).toBe("акцепт CFO");
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());

    // Navigation buttons and quick page jump input
    fireEvent.click(getByTestId("pdf-page-next"));
    expect(getByTestId("pdf-page-indicator").textContent).toContain("Стр. 5 / 6");
    expect(getByTestId("pdf-page-text").textContent).toContain("Порядок оформления приложений");

    const input = getByTestId("pdf-page-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "2" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(getByTestId("pdf-page-indicator").textContent).toContain("Стр. 2 / 6");
    expect(getByTestId("pdf-page-text").textContent).toContain("Стандартные тарифы");

    // External open button remains available in header
    fireEvent.click(getByTestId("md-preview-open-external"));
    expect(onOpenExternal).toHaveBeenCalledTimes(1);
  });

  it("отображает ошибку при недоступности readSpaceBlocks", async () => {
    const readSpaceBlocks = vi.fn().mockResolvedValue({ ok: false, error: { code: "failed", message: "boom" } });
    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpaceBlocks,
      onEvent: () => () => {},
    };
    const { getByTestId } = render(<PdfPagesPreviewPane path="docs/broken.pdf" onClose={() => {}} />);
    await waitFor(() => expect(getByTestId("md-preview-error")).toBeTruthy());
    expect(getByTestId("md-preview-error").textContent).toContain("Не удалось загрузить страницы документа.");
  });

  it("Сканированная страница в постраничном предпросмотре PDF показывает пометку Распознано со скана и подсвечивает цитату (Stage 2)", async () => {
    const readSpaceBlocks = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        path: "docs/scanned-contract.pdf",
        mediaType: "application/pdf",
        totalPages: 2,
        blocks: [
          { blockIndex: 0, parentId: "p1", sectionPath: "Стр. 1", text: "Титульный лист договора.", anchor: { kind: "pdf", page: 1 } },
          {
            blockIndex: 1,
            parentId: "p2",
            sectionPath: "Стр. 2 · Условия",
            text: "Скидка 7% требует обязательный акцепт CFO.",
            modality: "ocr",
            anchor: { kind: "image", page: 2, bbox: [0.1, 0.2, 0.85, 0.4], quote: "акцепт CFO" },
          },
        ],
      } satisfies ContextBlocksResponse,
    });
    Element.prototype.scrollIntoView = vi.fn();
    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpaceBlocks,
      onEvent: () => () => {},
    };

    const { container, getByTestId, queryByTestId } = render(
      <FilePreviewPane
        path="docs/scanned-contract.pdf"
        spaceId="spc_1"
        anchor={{ kind: "image", page: 2, quote: "акцепт CFO" }}
        onClose={() => {}}
      />,
    );

    await waitFor(() => expect(getByTestId("pdf-page-text")).toBeTruthy());
    expect(getByTestId("pdf-page-indicator").textContent).toContain("Стр. 2 / 2");
    expect(getByTestId("pdf-scanned-badge").textContent).toContain("Распознано со скана");
    expect(container.textContent).not.toMatch(/\b(vlm|ocr|rag)\b/i);
    expect(container.querySelector('mark[data-search-match="true"]')?.textContent).toBe("акцепт CFO");

    // Native page 1 does NOT display the scanned badge
    fireEvent.click(getByTestId("pdf-page-prev"));
    expect(queryByTestId("pdf-scanned-badge")).toBeNull();
  });
});
