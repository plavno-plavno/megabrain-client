import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextBlocksResponse } from "../../src/shared/context";
import { ImagePreviewPane, normalizePreviewBbox } from "./image-preview";
import { FilePreviewPane } from "./markdown-preview";

afterEach(() => {
  cleanup();
  delete (globalThis as { megabrain?: unknown }).megabrain;
});

const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

const SAMPLE_IMAGE_BLOCKS: ContextBlocksResponse = {
  path: "inbox/addendum-scan.png",
  mediaType: "image/png",
  blocks: [
    {
      blockIndex: 0,
      parentId: "img:r0",
      sectionPath: "Пункт 2",
      text: "Скидка 7% при полной предоплате до пятницы.",
      modality: "ocr",
      anchor: { kind: "image", bbox: [0.1, 0.25, 0.85, 0.45], quote: "Скидка 7%" },
    },
    {
      blockIndex: 1,
      parentId: "img:r1",
      sectionPath: "Подписи",
      text: "Финансовый директор Иванов И.И.",
      modality: "ocr",
      anchor: { kind: "image", bbox: [0.15, 0.72, 0.88, 0.92], quote: "Иванов И.И." },
    },
  ],
};

describe("ImagePreviewPane (space-context-stage-2)", () => {
  it("normalizePreviewBbox валидирует нормализованный bbox и отклоняет некорректные/вырожденные значения", () => {
    expect(normalizePreviewBbox([0.1, 0.25, 0.85, 0.45])).toEqual([0.1, 0.25, 0.85, 0.45]);
    expect(normalizePreviewBbox([1.5, 0.5, 0.2, 0.5])).toBeNull();
    expect(normalizePreviewBbox([-0.1, 0.2, 0.5, 0.5])).toBeNull();
    expect(normalizePreviewBbox([0.5, 0.5, 0.501, 0.501])).toBeNull();
    expect(normalizePreviewBbox([0.2, 0.2, Number.NaN, 0.8])).toBeNull();
  });

  it("Открытие цитаты со скриншота с подсветкой bbox в 60% сплит-панели, зум и Распознанный текст без inline style и ML-жаргона", async () => {
    const readSpacePreview = vi.fn().mockResolvedValue({ ok: true, value: { kind: "image", dataUrl: SAMPLE_PNG_DATA_URL } });
    const readSpaceBlocks = vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_IMAGE_BLOCKS });
    const onOpenExternal = vi.fn();
    Element.prototype.scrollIntoView = vi.fn();

    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpacePreview,
      readSpaceBlocks,
      onEvent: () => () => {},
    };

    const { container, getByTestId, getAllByTestId, queryByTestId } = render(
      <FilePreviewPane
        path="inbox/addendum-scan.png"
        spaceId="spc_1"
        anchor={{ kind: "image", bbox: [0.1, 0.25, 0.85, 0.45], quote: "Скидка 7%" }}
        onClose={() => {}}
        onOpenExternal={onOpenExternal}
      />,
    );

    await waitFor(() => expect(getByTestId("image-preview-img")).toBeTruthy());

    // 60% split layout, ZERO modals/dialogs, ZERO inline style="..." attributes (CSP style-src 'self')
    const pane = getByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-preview-kind")).toBe("image");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // SVG bbox overlay with normalized 0..1000 coordinates
    const overlay = getByTestId("image-bbox-overlay");
    expect(overlay.getAttribute("viewBox")).toBe("0 0 1000 1000");
    const rect = getByTestId("image-bbox-rect");
    expect(rect.getAttribute("x")).toBe("100");
    expect(rect.getAttribute("y")).toBe("250");
    expect(rect.getAttribute("width")).toBe("750");
    expect(rect.getAttribute("height")).toBe("200");

    // Discrete zoom controls using static Tailwind classes (still 0 inline style)
    fireEvent.click(getByTestId("image-zoom-in"));
    expect(pane.getAttribute("data-zoom")).toBe("125");
    expect(getByTestId("image-zoom-canvas").className).toContain("w-[125%]");
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    fireEvent.click(getByTestId("image-zoom-reset"));
    expect(pane.getAttribute("data-zoom")).toBe("100");
    expect(getByTestId("image-zoom-canvas").className).toContain("w-full");

    fireEvent.click(getByTestId("image-zoom-out"));
    expect(pane.getAttribute("data-zoom")).toBe("75");
    expect(getByTestId("image-zoom-canvas").className).toContain("w-[75%]");

    // Recognized text toggle & block click switches active bbox; zero ML jargon
    await waitFor(() => expect(getByTestId("image-recognized-text-toggle")).toBeTruthy());
    expect(queryByTestId("image-recognized-text-panel")).toBeNull();
    fireEvent.click(getByTestId("image-recognized-text-toggle"));

    const textPanel = getByTestId("image-recognized-text-panel");
    expect(textPanel.textContent).not.toMatch(/\b(vlm|ocr|rag)\b|вектор|чанк|эмбеддинг/i);
    expect(textPanel.querySelector('mark[data-search-match="true"]')?.textContent).toBe("Скидка 7%");

    const blocks = getAllByTestId("image-recognized-block");
    expect(blocks).toHaveLength(2);
    fireEvent.click(blocks[1]!);
    expect(getByTestId("image-bbox-rect").getAttribute("data-bbox")).toBe("0.15,0.72,0.88,0.92");

    // External open button remains available
    fireEvent.click(getByTestId("md-preview-open-external"));
    expect(onOpenExternal).toHaveBeenCalledTimes(1);
  });

  it("Некорректные координаты bbox не ломают просмотр и не рисуют битый прямоугольник", async () => {
    const readSpacePreview = vi.fn().mockResolvedValue({ ok: true, value: { kind: "image", dataUrl: SAMPLE_PNG_DATA_URL } });
    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpacePreview,
      onEvent: () => () => {},
    };

    const { getByTestId, queryByTestId } = render(
      <ImagePreviewPane
        path="inbox/broken-box.png"
        anchor={{ kind: "image", bbox: [1.5, 0.5, 0.2, 0.5] }}
        onClose={() => {}}
      />,
    );

    await waitFor(() => expect(getByTestId("image-preview-img")).toBeTruthy());
    expect(queryByTestId("image-bbox-overlay")).toBeNull();
  });
});
