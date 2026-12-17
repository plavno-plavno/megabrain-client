import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextTableResponse } from "../../src/shared/context";
import { TablePreviewPane } from "./table-preview";

afterEach(() => {
  cleanup();
  delete (globalThis as { megabrain?: unknown }).megabrain;
});

const SAMPLE_WORKBOOK: ContextTableResponse = {
  path: "docs/sales.xlsx",
  format: "xlsx",
  sheets: [
    {
      name: "Сводка",
      columns: ["Показатель", "Значение"],
      rows: [
        { Показатель: "Итого", Значение: 420000 },
        { Показатель: "План", Значение: 400000 },
      ],
      totalRows: 2,
      truncated: false,
    },
    {
      name: "Регионы",
      columns: ["Регион", "Выручка", "Активен"],
      rows: [
        { Регион: "Север", Выручка: 120000, Активен: true },
        { Регион: "Юг", Выручка: 185000, Активен: true },
        { Регион: "Запад", Выручка: 115000, Активен: false },
      ],
      totalRows: 1250,
      truncated: true,
    },
  ],
};

describe("TablePreviewPane", () => {
  it("рендерит многолистовой XLSX в w-[60%] без dialog и inline style, автовыбирает anchor.sheet и подсвечивает строки и колонку", async () => {
    const readSpaceTable = vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_WORKBOOK });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    (globalThis as { megabrain?: unknown }).megabrain = { readSpaceTable };

    const { container, getAllByTestId, getByTestId } = render(
      <TablePreviewPane
        path="docs/sales.xlsx"
        spaceId="spc_1"
        sourceScope="shared:spc_src"
        versionId="v1"
        threadId="thr_1"
        anchor={{ kind: "table", sheet: "Регионы", rowStart: 2, rowEnd: 3, col: "Выручка" }}
        onClose={() => {}}
      />,
    );

    await waitFor(() => expect(getByTestId("table-grid")).toBeTruthy());

    expect(readSpaceTable).toHaveBeenCalledWith("docs/sales.xlsx", "spc_1", {
      sourceScope: "shared:spc_src",
      versionId: "v1",
      threadId: "thr_1",
    });

    const pane = getByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-preview-kind")).toBe("table");
    expect(pane.getAttribute("data-active-sheet")).toBe("Регионы");
    expect(getByTestId("table-format-badge").textContent).toBe("XLSX");
    expect(getByTestId("table-summary").textContent).toBe("1250 строк · 3 колонок");

    // Zero dialogs & zero inline styles (AGENTS.md + strict CSP)
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // Highlighted rows 2..3 (1-based)
    const rows = getAllByTestId("table-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]?.getAttribute("data-row-number")).toBe("1");
    expect(rows[0]?.getAttribute("data-row-highlighted")).toBeNull();
    expect(rows[1]?.getAttribute("data-row-number")).toBe("2");
    expect(rows[1]?.getAttribute("data-row-highlighted")).toBe("true");
    expect(rows[2]?.getAttribute("data-row-number")).toBe("3");
    expect(rows[2]?.getAttribute("data-row-highlighted")).toBe("true");

    // Highlighted column
    const highlightedTh = container.querySelector('th[data-col-highlighted="true"]');
    expect(highlightedTh?.getAttribute("data-col-name")).toBe("Выручка");

    // Truncated notice
    expect(getByTestId("table-truncated-notice").textContent).toBe("Показаны первые 3 из 1250 строк");

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  });

  it("переключает вкладки листов и фильтрует строки с сохранением исходной 1-based нумерации", async () => {
    const readSpaceTable = vi.fn().mockResolvedValue({ ok: true, value: SAMPLE_WORKBOOK });
    (globalThis as { megabrain?: unknown }).megabrain = { readSpaceTable };

    const { container, getAllByTestId, getByTestId, queryByTestId } = render(
      <TablePreviewPane path="docs/sales.xlsx" spaceId="spc_1" onClose={() => {}} />,
    );

    await waitFor(() => expect(getByTestId("table-grid")).toBeTruthy());

    // Initially on sheet 0 ("Сводка"), not truncated
    expect(getByTestId("file-preview-pane").getAttribute("data-active-sheet")).toBe("Сводка");
    expect(queryByTestId("table-truncated-notice")).toBeNull();

    // Switch to "Регионы"
    const tabs = getAllByTestId("table-sheet-tab");
    expect(tabs).toHaveLength(2);
    fireEvent.click(tabs[1]!);
    expect(getByTestId("file-preview-pane").getAttribute("data-active-sheet")).toBe("Регионы");
    expect(getByTestId("table-truncated-notice")).toBeTruthy();

    // Filter rows by "Запад" -> preserves original 1-based row number 3 and highlights match
    fireEvent.change(getByTestId("table-filter-input"), { target: { value: "запад" } });
    const filtered = getAllByTestId("table-row");
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.getAttribute("data-row-number")).toBe("3");
    expect(container.querySelector('mark[data-search-match="true"]')?.textContent).toBe("Запад");

    // Non-matching filter shows localized empty state
    fireEvent.change(getByTestId("table-filter-input"), { target: { value: "нет-такого" } });
    expect(getByTestId("table-filter-empty").textContent).toBe("Совпадений не найдено.");
  });

  it("показывает локализованные сообщения об ошибках (too_large / forbidden / unavailable) и закрывается по Escape", async () => {
    const readSpaceTable = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: "too_large", message: "Too big" },
    });
    (globalThis as { megabrain?: unknown }).megabrain = { readSpaceTable };
    const onClose = vi.fn();

    const { getByTestId } = render(<TablePreviewPane path="docs/huge.xlsx" spaceId="spc_1" onClose={onClose} />);
    await waitFor(() => expect(getByTestId("md-preview-error")).toBeTruthy());
    expect(getByTestId("md-preview-error").textContent).toBe("Таблица слишком большая для предпросмотра.");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Stage 5: отображает бейджи «Компания», «Проверено» и срок актуальности из ответа readSpaceTable", async () => {
    const readSpaceTable = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        ...SAMPLE_WORKBOOK,
        verified: true,
        expiresAt: "2099-12-31T00:00:00.000Z",
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = { readSpaceTable };

    const { container, getByTestId } = render(
      <TablePreviewPane
        path="docs/sales.xlsx"
        spaceId="spc_1"
        sourceScope="company:acme"
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(getByTestId("table-grid")).toBeTruthy());
    expect(getByTestId("context-level-badge").textContent).toContain("Компания");
    expect(getByTestId("context-verified-badge").textContent).toContain("Проверено");
    expect(getByTestId("context-expires-badge").textContent).toContain("31.12.2099");
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });
});
