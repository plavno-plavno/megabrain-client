import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CitationRef } from "../../src/shared/context";
import { CitationList, DbCitationNotice, Markdown } from "./markdown";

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

  it("форматирует цитаты изображений (область, стр. N, изображение) и выжимок тредов без ML-жаргона (Stage 2)", () => {
    const stage2Citations: readonly CitationRef[] = [
      {
        index: 1,
        citationId: "cit-img-bbox",
        sourceId: "inbox/addendum-scan.png",
        scope: "shared:spc_1",
        spaceId: "spc_1",
        filePath: "inbox/addendum-scan.png",
        title: "addendum-scan.png",
        snippet: "Скидка 7% при предоплате",
        anchor: { kind: "image", bbox: [0.1, 0.2, 0.8, 0.4], quote: "Скидка 7%" },
      },
      {
        index: 2,
        citationId: "cit-scan-pdf",
        sourceId: "docs/scan.pdf",
        scope: "shared:spc_1",
        spaceId: "spc_1",
        filePath: "docs/scan.pdf",
        title: "scan.pdf",
        snippet: "Отсрочка 30 дней",
        anchor: { kind: "image", page: 2 },
      },
      {
        index: 3,
        citationId: "cit-img-plain",
        sourceId: "docs/diagram.png",
        scope: "shared:spc_1",
        spaceId: "spc_1",
        filePath: "docs/diagram.png",
        title: "diagram.png",
        snippet: "Архитектурная схема",
        anchor: { kind: "image" },
      },
      {
        index: 4,
        citationId: "cit-thread-summary",
        sourceId: "thread:pricing",
        scope: "shared:spc_1",
        spaceId: "spc_1",
        title: "#pricing",
        snippet: "CFO утвердил скидку 7%",
        anchor: { kind: "message", threadId: "pricing", messageId: "m-42", seq: 15 },
      },
    ];

    const onOpenCitation = vi.fn();
    const { getByTestId, getAllByTestId } = render(
      <CitationList citations={stage2Citations} onOpenCitation={onOpenCitation} />,
    );

    const list = getByTestId("citation-list");
    expect(list.textContent).not.toMatch(/\b(vlm|ocr|rag)\b|вектор|чанк|эмбеддинг/i);

    const items = getAllByTestId("citation-source-item");
    expect(items).toHaveLength(4);
    expect(items[0]?.getAttribute("data-citation-kind")).toBe("image");
    expect(items[0]?.textContent).toContain("addendum-scan.png");
    expect(items[0]?.textContent).toContain("область");
    expect(items[1]?.textContent).toContain("стр. 2");
    expect(items[2]?.textContent).toContain("изображение");
    expect(items[3]?.getAttribute("data-citation-kind")).toBe("message");
    expect(items[3]?.textContent).toContain("#pricing");
    expect(items[3]?.textContent).toContain("сообщение");

    fireEvent.click(items[3]!);
    expect(onOpenCitation).toHaveBeenCalledWith(stage2Citations[3]);
  });

  it("отображает бейджи «Проверено», уровня («Компания»/«Департамент») и «Устарело» в CitationList и DbCitationNotice (Stage 5)", () => {
    const stage5Citations: readonly CitationRef[] = [
      {
        index: 1,
        citationId: "cit-co",
        sourceId: "docs/hr-policy.pdf",
        scope: "company:acme",
        filePath: "docs/hr-policy.pdf",
        title: "hr-policy.pdf",
        snippet: "Отпуск оформляется за 14 дней",
        anchor: { kind: "pdf", page: 2 },
        verified: true,
        level: "company",
      },
      {
        index: 2,
        citationId: "cit-expired",
        sourceId: "docs/old-price.pdf",
        scope: "dept:7",
        filePath: "docs/old-price.pdf",
        title: "old-price.pdf",
        snippet: "Прайс 2024",
        anchor: { kind: "pdf", page: 1 },
        verified: true,
        level: "department",
        departmentName: "Продажи",
        expiresAt: "2024-01-01T00:00:00.000Z",
      },
      {
        index: 3,
        citationId: "cit-db-co",
        sourceId: "mcp:erp/customers",
        scope: "company:acme",
        title: "ERP",
        snippet: "Справочник клиентов",
        anchor: { kind: "db", connectionId: "erp", table: "customers" },
        verified: true,
      },
    ];

    const { container, getAllByTestId, getByTestId } = render(
      <>
        <CitationList citations={stage5Citations} onOpenCitation={() => {}} />
        <DbCitationNotice citation={stage5Citations[2]!} onClose={() => {}} />
      </>,
    );

    const items = getAllByTestId("citation-source-item");
    expect(items[0]?.getAttribute("data-citation-level")).toBe("company");
    expect(items[0]?.textContent).toContain("Компания");
    expect(items[0]?.textContent).toContain("Проверено");
    expect(items[0]?.textContent).not.toContain("Устарело");

    expect(items[1]?.getAttribute("data-citation-level")).toBe("department");
    expect(items[1]?.getAttribute("data-citation-expired")).toBe("true");
    expect(items[1]?.textContent).toContain("Продажи");
    expect(items[1]?.textContent).toContain("Устарело");
    expect(items[1]?.textContent).not.toContain("Проверено");

    const dbNotice = getByTestId("db-citation-notice");
    expect(dbNotice.textContent).toContain("Компания");
    expect(dbNotice.textContent).toContain("Проверено");
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });
});
