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

  it("client-ui-performance: Виртуализация таблицы 500 строк в TablePreviewPane без inline-стилей", async () => {
    const columns = Array.from({ length: 20 }, (_, i) => `C${i + 1}`);
    const rows = Array.from({ length: 500 }, (_, r) => {
      const rec: Record<string, string | number> = {};
      for (let c = 0; c < columns.length; c += 1) {
        rec[columns[c]!] = c === 0 ? `Row-${r + 1}` : (r + 1) * 10 + c;
      }
      return rec;
    });
    const bigWorkbook: ContextTableResponse = {
      path: "docs/large-500.xlsx",
      format: "xlsx",
      sheets: [{ name: "Данные", columns, rows, totalRows: 500, truncated: false }],
    };
    const readSpaceTable = vi.fn().mockResolvedValue({ ok: true, value: bigWorkbook });
    (globalThis as { megabrain?: unknown }).megabrain = { readSpaceTable };

    const { container, getAllByTestId, getByTestId } = render(
      <TablePreviewPane path="docs/large-500.xlsx" spaceId="spc_1" onClose={() => {}} />,
    );
    await waitFor(() => expect(getByTestId("table-grid")).toBeTruthy());

    // Strict AGENTS.md & CSP invariants: 60% split pane, 0 dialogs, 0 inline style="...".
    expect(getByTestId("file-preview-pane").className).toContain("w-[60%]");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // Virtualization mounts strictly < 100 <tr> nodes out of 500 rows, using VirtualSpacer rows.
    const initialTrs = container.querySelectorAll("tbody tr");
    expect(initialTrs.length).toBeGreaterThan(0);
    expect(initialTrs.length).toBeLessThan(100);
    expect(container.querySelector('tr[data-virtual-spacer="bottom"]')).not.toBeNull();

    // Scrolling updates the mounted window while keeping DOM row count < 100 and 0 inline styles.
    const scroller = getByTestId("table-preview-pane");
    scroller.scrollTop = 7200; // ~row 200 (200 * 36px)
    fireEvent.scroll(scroller);
    await waitFor(() => expect(container.querySelector('tr[data-row-number="200"]')).not.toBeNull());
    expect(container.querySelectorAll("tbody tr").length).toBeLessThan(100);
    expect(container.querySelector('tr[data-virtual-spacer="top"]')).not.toBeNull();
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // Filtering finds row 420 accurately with original 1-based row number and highlighted term.
    fireEvent.change(getByTestId("table-filter-input"), { target: { value: "Row-420" } });
    await waitFor(() => {
      const filteredRows = getAllByTestId("table-row");
      expect(filteredRows).toHaveLength(1);
      expect(filteredRows[0]?.getAttribute("data-row-number")).toBe("420");
    });
    expect(container.querySelector('mark[data-search-match="true"]')?.textContent).toBe("Row-420");
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });

  it("client-ui-performance: Переход по табличной цитате в виртуализированной таблице", async () => {
    const columns = ["Код", "Отдел", "Сумма"];
    const rows = Array.from({ length: 500 }, (_, r) => ({
      Код: `K-${r + 1}`,
      Отдел: `Отдел ${r + 1}`,
      Сумма: (r + 1) * 100,
    }));
    const bigWorkbook: ContextTableResponse = {
      path: "docs/large-500.xlsx",
      format: "xlsx",
      sheets: [{ name: "Данные", columns, rows, totalRows: 500, truncated: false }],
    };
    const readSpaceTable = vi.fn().mockResolvedValue({ ok: true, value: bigWorkbook });
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    (globalThis as { megabrain?: unknown }).megabrain = { readSpaceTable };

    const { container, getByTestId } = render(
      <TablePreviewPane
        path="docs/large-500.xlsx"
        spaceId="spc_1"
        anchor={{ kind: "table", sheet: "Данные", rowStart: 350, rowEnd: 350, col: "Сумма" }}
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(getByTestId("table-grid")).toBeTruthy());

    // Target row 350 must immediately enter the virtualized window and be highlighted.
    const row350 = await waitFor(() => {
      const el = container.querySelector('tr[data-row-number="350"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(row350.getAttribute("data-row-highlighted")).toBe("true");
    expect(container.querySelectorAll("tbody tr").length).toBeLessThan(100);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" }));
  });
});
