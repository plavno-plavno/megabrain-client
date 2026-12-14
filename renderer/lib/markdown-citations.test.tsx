import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CitationRef } from "../../src/shared/context";
import { CitationList, Markdown } from "./markdown";

afterEach(cleanup);

const CITATIONS: readonly CitationRef[] = [
  {
    index: 1,
    citationId: "cit-1",
    sourceId: "docs/reglament.pdf",
    scope: "shared:spc_1",
    spaceId: "spc_1",
    filePath: "docs/reglament.pdf",
    title: "reglament.pdf",
    sectionPath: "Раздел 2",
    snippet: "Скидка свыше 5% требует акцепта CFO <script>window.__xss=1</script>",
    anchor: { kind: "pdf", page: 4, quote: "свыше 5%" },
  },
  {
    index: 2,
    citationId: "cit-2",
    sourceId: "docs/pricing.ts",
    scope: "shared:spc_1",
    spaceId: "spc_1",
    filePath: "docs/pricing.ts",
    title: "pricing.ts",
    snippet: "export const MAX_DISCOUNT = 5;",
    anchor: { kind: "code", lineStart: 42 },
  },
];

describe("space-context-ui: безопасный рендер цитат и блока Источники", () => {
  it("рендерит совпадающие маркеры [1], [2] как кликабельные чипы и оставляет [99] обычным текстом", () => {
    const onOpenCitation = vi.fn();
    const { container, getAllByTestId } = render(
      <Markdown
        text={"Скидка 7% требует акцепта [1], лимит задан в коде [2], а неизвестный маркер [99] и код `[1]` не кликаются."}
        openLink={() => {}}
        citations={CITATIONS}
        onOpenCitation={onOpenCitation}
      />,
    );

    const chips = getAllByTestId("citation-chip");
    expect(chips).toHaveLength(2);
    expect(chips[0]?.textContent).toBe("[1]");
    expect(chips[1]?.textContent).toBe("[2]");
    expect(container.textContent).toContain("[99]");
    expect(container.querySelector("code")?.textContent).toBe("[1]");

    fireEvent.click(chips[0]!);
    expect(onOpenCitation).toHaveBeenCalledTimes(1);
    expect(onOpenCitation).toHaveBeenCalledWith(CITATIONS[0]);
  });

  it("рендерит CitationList с файлом и локацией без ML-жаргона и экранирует <script>", () => {
    const onOpenCitation = vi.fn();
    const { container, getByTestId, getAllByTestId } = render(
      <>
        <Markdown
          text={"Ответ с <script>window.__xss=2</script> и ссылкой [1]"}
          openLink={() => {}}
          citations={CITATIONS}
          onOpenCitation={onOpenCitation}
        />
        <CitationList citations={CITATIONS} onOpenCitation={onOpenCitation} />
      </>,
    );

    expect(container.querySelector("script")).toBeNull();
    expect((window as { __xss?: number }).__xss).toBeUndefined();

    const list = getByTestId("citation-list");
    expect(list.textContent).toContain("Источники");
    expect(list.textContent).not.toMatch(/вектор|чанк|rag|эмбеддинг/i);

    const items = getAllByTestId("citation-source-item");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("reglament.pdf");
    expect(items[0]?.textContent).toContain("стр. 4");
    expect(items[1]?.textContent).toContain("pricing.ts");
    expect(items[1]?.textContent).toContain("строка 42");

    fireEvent.click(items[1]!);
    expect(onOpenCitation).toHaveBeenCalledWith(CITATIONS[1]);
  });
});
