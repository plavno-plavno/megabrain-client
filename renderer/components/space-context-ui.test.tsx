import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CitationRef } from "../../src/shared/context";
import type { DialogState } from "../../src/shared/dialog";
import type { ApprovalView, UiEvent } from "../../src/shared/ui";
import { ApprovalScreen } from "./approval";
import { CodeEditor } from "./code-editor";
import { ContextMetaBadges } from "./context-meta-badges";
import { DocxEditorPane } from "./docx-editor";
import { ArtifactCard, AttachmentChip, SpaceFilesPage } from "./space-files";
import { SpaceThreadView } from "./space-thread";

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
  delete (globalThis as { megabrain?: unknown }).megabrain;
  delete (globalThis as { megabrainApproval?: unknown }).megabrainApproval;
});

const PDF_CITATION: CitationRef = {
  index: 1,
  citationId: "cit-pdf",
  sourceId: "docs/reglament.pdf",
  scope: "shared:spc_1",
  spaceId: "spc_1",
  filePath: "docs/reglament.pdf",
  title: "reglament.pdf",
  snippet: "Скидка свыше 5% требует акцепт CFO",
  anchor: { kind: "pdf", page: 4, quote: "акцепт CFO" },
};

const MSG_CITATION: CitationRef = {
  index: 2,
  citationId: "cit-msg",
  sourceId: "msg-10",
  scope: "shared:spc_1",
  spaceId: "spc_1",
  title: "Тред #pricing",
  snippet: "Ранее договорились не превышать 5%",
  anchor: { kind: "message", threadId: "thr_pricing", messageId: "msg-10", seq: 10 },
};

describe("space-context-ui: цитаты, originThreadId, статусы индексации, /approval и якоря Code/DOCX", () => {
  it("2.2 & 3.1: клик по цитате в SpaceThreadView открывает PDF-превью w-[60%] на стр. 4 без dialog, а message-цитата вызывает onNavigateCitation", async () => {
    const readSpaceBlocks = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        path: "docs/reglament.pdf",
        mediaType: "application/pdf",
        totalPages: 5,
        blocks: [
          { blockIndex: 0, parentId: "p1", sectionPath: "Page 1", text: "Стр 1", anchor: { kind: "pdf", page: 1 } },
          { blockIndex: 3, parentId: "p4", sectionPath: "Page 4", text: "Нужен акцепт CFO", anchor: { kind: "pdf", page: 4 } },
        ],
      },
    });
    const attachFiles = vi.fn().mockResolvedValue([]);
    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpaceBlocks,
      attachFiles,
      markThreadRead: vi.fn().mockResolvedValue({ ok: true }),
      onEvent: () => () => {},
    };

    const dialog: DialogState = {
      items: [
        {
          kind: "assistant",
          id: "a-1",
          text: "Скидка 7% требует согласования [1], как обсуждали ранее [2].",
          final: true,
          citations: [PDF_CITATION, MSG_CITATION],
        },
      ],
      tasks: {},
      approvals: {},
    };

    const onNavigateCitation = vi.fn();
    const { container, getAllByTestId, getByTestId } = render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="thr_pricing"
        threadTitle="Цены"
        spaceRole="editor"
        agents={[]}
        dialog={dialog}
        attachments={[]}
        online={true}
        onRemoveAttachment={() => {}}
        onSent={() => {}}
        onNavigateCitation={onNavigateCitation}
      />,
    );

    // Click citation [1] -> opens inline 60% PDF preview on page 4
    const chips = getAllByTestId("citation-chip");
    expect(chips).toHaveLength(2);
    fireEvent.click(chips[0]!);

    await waitFor(() => expect(getByTestId("pdf-page-text")).toBeTruthy());
    const pane = getByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-pdf-page")).toBe("4");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelector('mark[data-search-match="true"]')?.textContent).toBe("акцепт CFO");

    // Click citation [2] (message anchor) -> invokes onNavigateCitation
    fireEvent.click(chips[1]!);
    expect(onNavigateCitation).toHaveBeenCalledWith(MSG_CITATION);

    // Task 2.3: attach button from SpaceThreadView passes originThreadId = threadId
    fireEvent.click(getByTestId("thread-attach"));
    expect(attachFiles).toHaveBeenCalledWith({
      spaceId: "spc_1",
      streamKey: "space:spc_1:thread:thr_pricing",
      originThreadId: "thr_pricing",
    });
  });

  it("Stage 3 (2.2): SpaceThreadView рендерит ContextBar и пробрасывает sourceScope и versionId для цитат из расшаренного контекста", async () => {
    const readSpaceBlocks = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        path: "docs/contract.pdf",
        mediaType: "application/pdf",
        totalPages: 2,
        blocks: [
          { blockIndex: 0, parentId: "p1", sectionPath: "Page 1", text: "Цена 100 рублей (версия снимка)", anchor: { kind: "pdf", page: 1 } },
        ],
      },
    });
    const getActiveContexts = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        items: [
          {
            kind: "named",
            id: "ctx_1",
            contextId: "ctx_1",
            shareId: "shr_1",
            label: "Тендер Ромашка",
            mode: "snapshot",
            snapshotAt: "2026-12-14T08:00:00.000Z",
          },
        ],
        hasDepartmentContext: false,
        hasCompanyContext: false,
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpaceBlocks,
      getActiveContexts,
      markThreadRead: vi.fn().mockResolvedValue({ ok: true }),
      onEvent: () => () => {},
    };

    const sharedCitation: CitationRef = {
      index: 1,
      citationId: "cit-shared",
      sourceId: "docs/contract.pdf",
      scope: "shared:spc_a",
      spaceId: "spc_a",
      filePath: "docs/contract.pdf",
      versionId: "v1",
      contextId: "ctx_1",
      title: "contract.pdf",
      snippet: "Цена 100 рублей",
      anchor: { kind: "pdf", page: 1, quote: "100 рублей" },
    };

    const dialog: DialogState = {
      items: [{ kind: "assistant", id: "a-shared", text: "По договору цена 100 рублей [1].", final: true, citations: [sharedCitation] }],
      tasks: {},
      approvals: {},
    };

    const { container, getByTestId, queryByTestId } = render(
      <SpaceThreadView
        spaceId="spc_b"
        spaceTitle="Закупки"
        threadId="thr_2"
        threadTitle="#compare"
        spaceRole="editor"
        agents={[]}
        dialog={dialog}
        attachments={[]}
        online={true}
        onRemoveAttachment={() => {}}
        onSent={() => {}}
      />,
    );

    await waitFor(() => expect(getByTestId("context-chip-named")).toBeTruthy());
    expect(getByTestId("context-bar").textContent).toContain("Тендер Ромашка · снимок от 14.12");
    expect(queryByTestId("context-chip-department")).toBeNull();

    // Click citation from shared context -> forwards sourceScope + versionId + threadId and opens w-[60%] FilePreviewPane without dialog
    fireEvent.click(getByTestId("citation-chip"));
    await waitFor(() => expect(getByTestId("pdf-page-text")).toBeTruthy());
    expect(readSpaceBlocks).toHaveBeenCalledWith("docs/contract.pdf", "spc_b", {
      sourceScope: "shared:spc_a",
      versionId: "v1",
      threadId: "thr_2",
    });
    expect(getByTestId("file-preview-pane").className).toContain("w-[60%]");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  });

  it("2.3 & 3.1: SpaceFilesPage, ArtifactCard и AttachmentChip показывают реактивный бейдж индексации, а клик по PDF открывает FilePreviewPane", async () => {
    const listeners = new Set<(e: UiEvent) => void>();
    const openSpaceFile = vi.fn().mockResolvedValue({ ok: true });
    const readSpaceBlocks = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        path: "inbox/brief.pdf",
        mediaType: "application/pdf",
        totalPages: 2,
        blocks: [{ blockIndex: 0, parentId: "p1", sectionPath: "Page 1", text: "Бриф проекта", anchor: { kind: "pdf", page: 1 } }],
      },
    });
    const listSpace = vi.fn().mockResolvedValue({
      ok: true,
      value: [
        {
          path: "inbox/brief.pdf",
          size: 4096,
          mediaType: "application/pdf",
          createdAt: "2026-12-12T10:00:00Z",
          indexStatus: "indexing",
          author: { user: "user:1" },
        },
      ],
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      listSpace,
      openSpaceFile,
      readSpaceBlocks,
      onEvent: (cb: (e: UiEvent) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };

    const { container, getByTestId } = render(<SpaceFilesPage online={true} spaceId="spc_1" spaceRole="editor" />);
    await waitFor(() => expect(getByTestId("index-status-badge")).toBeTruthy());
    expect(getByTestId("index-status-badge").getAttribute("data-index-status")).toBe("indexing");
    expect(getByTestId("index-status-badge").textContent).toContain("Индексируется");

    // Emit live context.indexing -> ready
    act(() => {
      for (const cb of listeners) cb({ kind: "context.indexing", spaceId: "spc_1", path: "inbox/brief.pdf", status: "ready" });
    });
    expect(getByTestId("index-status-badge").getAttribute("data-index-status")).toBe("ready");
    expect(getByTestId("index-status-badge").textContent).toContain("Готово к поиску");

    // Click PDF -> opens inline 60% FilePreviewPane instead of OS openSpaceFile
    fireEvent.click(getByTestId("space-open"));
    await waitFor(() => expect(getByTestId("pdf-page-text")).toBeTruthy());
    expect(openSpaceFile).not.toHaveBeenCalled();
    expect(getByTestId("file-preview-pane").className).toContain("w-[60%]");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);

    // ArtifactCard & AttachmentChip render IndexStatusBadge
    cleanup();
    const chip = render(
      <>
        <ArtifactCard title="Отчёт" path="artifacts/r1/report.pdf" indexStatus="ready" onOpen={() => {}} onSave={() => {}} />
        <AttachmentChip
          a={{ kind: "attachment", id: "a1", name: "brief.pdf", size: 1200, state: "ready", path: "inbox/brief.pdf" }}
          indexStatus="failed"
          onRemove={() => {}}
        />
      </>,
    );
    const badges = chip.getAllByTestId("index-status-badge");
    expect(badges.map((b) => b.getAttribute("data-index-status"))).toEqual(["ready", "failed"]);
  });

  it("2.4: окно /approval показывает предупреждающий баннер при reason=untrusted_context и скрывает его при policy", async () => {
    let currentView: ApprovalView = {
      kind: "server",
      requestId: "req-1",
      tool: "mcp_mail_send",
      args: '{\n  "to": "ext@acme.test"\n}',
      scope: "call",
      runId: "run/1",
      reason: "untrusted_context",
    };
    const listeners = new Set<() => void>();
    (globalThis as { megabrainApproval?: unknown }).megabrainApproval = {
      current: vi.fn(async () => currentView),
      decide: vi.fn(async () => true),
      language: vi.fn(async () => "ru"),
      onChange: (cb: () => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };

    const { getByTestId, queryByTestId } = render(<ApprovalScreen />);
    await waitFor(() => expect(getByTestId("approval-untrusted-context")).toBeTruthy());
    expect(getByTestId("approval-untrusted-context").textContent).toContain("документы из контекста пространства");

    // Switch to policy approval -> banner is not rendered
    currentView = { ...currentView, requestId: "req-2", reason: "policy" };
    act(() => {
      for (const cb of listeners) cb();
    });
    await waitFor(() => expect(queryByTestId("approval-untrusted-context")).toBeNull());
  });

  it("3.3: CodeEditor переходит к указанной строке jumpToLine, а DocxEditorPane скроллит к разделу/цитате", async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `const line_${i + 1} = ${i + 1};`).join("\n");
    const code = render(<CodeEditor value={lines} path="docs/pricing.ts" readOnly={true} jumpToLine={42} />);
    const editorEl = code.getByTestId("code-editor");
    expect(editorEl.getAttribute("data-jump-line")).toBe("42");

    // DocxEditorPane anchorHeading & anchorQuote
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const readDocx = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        blueprint: {
          version: 1,
          meta: { title: "Регламент" },
          page: { size: "A4", orientation: "portrait", margins: "normal" },
          headerFooter: {},
          theme: "corporate",
          blocks: [
            { id: "h1", type: "heading", level: 1, runs: [{ text: "Введение" }] },
            { id: "h2", type: "heading", level: 2, runs: [{ text: "Лимиты скидок" }] },
            { id: "p1", type: "paragraph", runs: [{ text: "Максимальная скидка без акцепта — 5%." }] },
          ],
        },
        sha256: "a".repeat(64),
        fidelity: "lossless",
        warnings: [],
        wordCount: 10,
        sectionsCount: 2,
        estimatedPages: 1,
        size: 1024,
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      readDocx,
      onEvent: () => () => {},
    };

    const docx = render(
      <DocxEditorPane
        path="docs/policy.docx"
        spaceId="spc_1"
        anchorHeading="Лимиты скидок"
        anchorQuote="без акцепта"
        onClose={() => {}}
      />,
    );
    await waitFor(() => expect(docx.getByTestId("docx-editor-content")).toBeTruthy());
    expect(docx.getByTestId("file-preview-pane").getAttribute("data-anchor-heading")).toBe("Лимиты скидок");
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  });

  it("Stage 2: клик по PNG в SpaceFilesPage открывает встроенную 60% ImagePreviewPane вместо openSpaceFile", async () => {
    const openSpaceFile = vi.fn();
    const readSpacePreview = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        kind: "image",
        dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      },
    });
    const readSpaceBlocks = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        path: "inbox/diagram.png",
        mediaType: "image/png",
        blocks: [],
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      listSpace: vi.fn().mockResolvedValue({
        ok: true,
        value: [
          {
            path: "inbox/diagram.png",
            size: 2048,
            mediaType: "image/png",
            createdAt: "2026-12-14T12:00:00Z",
            indexStatus: "ready",
            author: { user: "u1" },
          },
        ],
      }),
      openSpaceFile,
      readSpacePreview,
      readSpaceBlocks,
      onEvent: () => () => {},
    };

    const { container, getByTestId } = render(<SpaceFilesPage online={true} spaceId="spc_1" spaceRole="editor" />);
    await waitFor(() => expect(getByTestId("space-open")).toBeTruthy());
    fireEvent.click(getByTestId("space-open"));

    await waitFor(() => expect(getByTestId("image-preview-img")).toBeTruthy());
    expect(openSpaceFile).not.toHaveBeenCalled();
    expect(getByTestId("file-preview-pane").className).toContain("w-[60%]");
    expect(getByTestId("file-preview-pane").getAttribute("data-preview-kind")).toBe("image");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  });

  it("Stage 4 (2.2): цитата table в SpaceThreadView открывает TablePreviewPane w-[60%] с нужным листом, а цитата db показывает inline db-citation-notice", async () => {
    const openSpaceFile = vi.fn();
    const readSpaceTable = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        path: "docs/sales.xlsx",
        format: "xlsx",
        sheets: [
          {
            name: "Сводка",
            columns: ["Показатель", "Значение"],
            rows: [{ Показатель: "Итого", Значение: 420000 }],
            totalRows: 1,
            truncated: false,
          },
          {
            name: "Регионы",
            columns: ["Регион", "Выручка"],
            rows: [
              { Регион: "Север", Выручка: 120000 },
              { Регион: "Юг", Выручка: 185000 },
              { Регион: "Запад", Выручка: 115000 },
            ],
            totalRows: 3,
            truncated: false,
          },
        ],
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      readSpaceTable,
      openSpaceFile,
      markThreadRead: vi.fn().mockResolvedValue({ ok: true }),
      onEvent: () => () => {},
    };

    const tableCitation: CitationRef = {
      index: 1,
      citationId: "cit-tbl",
      sourceId: "docs/sales.xlsx",
      scope: "shared:spc_1",
      spaceId: "spc_1",
      filePath: "docs/sales.xlsx",
      title: "sales.xlsx",
      snippet: "Юг: 185000, Запад: 115000",
      anchor: { kind: "table", sheet: "Регионы", rowStart: 2, rowEnd: 3, col: "Выручка" },
    };
    const dbCitation: CitationRef = {
      index: 2,
      citationId: "cit-db",
      sourceId: "mcp:pg_sales/orders",
      scope: "shared:spc_1",
      spaceId: "spc_1",
      title: "CRM Postgres",
      snippet: "Таблица orders содержит заказы клиентов за Q4",
      anchor: { kind: "db", connectionId: "pg_sales", table: "orders" },
    };

    const dialog: DialogState = {
      items: [
        {
          kind: "assistant",
          id: "a-s4",
          text: "Выручка по Югу и Западу отражена в отчёте [1], детализация заказов хранится в БД [2].",
          final: true,
          citations: [tableCitation, dbCitation],
        },
      ],
      tasks: {},
      approvals: {},
    };

    const { container, getAllByTestId, getByTestId, queryByTestId } = render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="thr_sales"
        threadTitle="Продажи"
        spaceRole="editor"
        agents={[]}
        dialog={dialog}
        attachments={[]}
        online={true}
        onRemoveAttachment={() => {}}
        onSent={() => {}}
      />,
    );

    const sourceItems = getAllByTestId("citation-source-item");
    expect(sourceItems).toHaveLength(2);
    expect(sourceItems[0]?.getAttribute("data-citation-kind")).toBe("table");
    expect(sourceItems[0]?.textContent).toContain("Лист «Регионы», стр. 2–3");
    expect(sourceItems[1]?.getAttribute("data-citation-kind")).toBe("db");
    expect(sourceItems[1]?.textContent).toContain("БД · orders");

    // Click table citation -> opens inline 60% TablePreviewPane on sheet "Регионы" with rows 2..3 highlighted
    fireEvent.click(sourceItems[0]!);
    await waitFor(() => expect(getByTestId("table-grid")).toBeTruthy());
    const pane = getByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-preview-kind")).toBe("table");
    expect(pane.getAttribute("data-active-sheet")).toBe("Регионы");
    expect(container.querySelectorAll('tr[data-row-highlighted="true"]')).toHaveLength(2);
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);

    // Click db citation -> shows inline db-citation-notice, never calls openSpaceFile
    fireEvent.click(sourceItems[1]!);
    const notice = getByTestId("db-citation-notice");
    expect(notice.textContent).toContain("Источник базы данных: CRM Postgres · таблица orders");
    expect(notice.textContent).toContain("Таблица orders содержит заказы клиентов за Q4");
    expect(openSpaceFile).not.toHaveBeenCalled();
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);

    // Dismiss db-citation-notice
    fireEvent.click(getByTestId("db-citation-notice-close"));
    expect(queryByTestId("db-citation-notice")).toBeNull();
  });

  it("Stage 4 (2.2): клик по .xlsx в SpaceFilesPage открывает встроенную 60% TablePreviewPane вместо openSpaceFile", async () => {
    const openSpaceFile = vi.fn();
    const readSpaceTable = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        path: "docs/budget.xlsx",
        format: "xlsx",
        sheets: [
          {
            name: "Бюджет",
            columns: ["Статья", "Сумма"],
            rows: [{ Статья: "Инфраструктура", Сумма: 50000 }],
            totalRows: 1,
            truncated: false,
          },
        ],
      },
    });
    (globalThis as { megabrain?: unknown }).megabrain = {
      listSpace: vi.fn().mockResolvedValue({
        ok: true,
        value: [
          {
            path: "docs/budget.xlsx",
            size: 8192,
            mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            createdAt: "2026-12-15T00:00:00Z",
            indexStatus: "ready",
            author: { user: "u1" },
          },
        ],
      }),
      openSpaceFile,
      readSpaceTable,
      onEvent: () => () => {},
    };

    const { container, getByTestId } = render(<SpaceFilesPage online={true} spaceId="spc_1" spaceRole="editor" />);
    await waitFor(() => expect(getByTestId("space-open")).toBeTruthy());
    fireEvent.click(getByTestId("space-open"));

    await waitFor(() => expect(getByTestId("table-grid")).toBeTruthy());
    expect(openSpaceFile).not.toHaveBeenCalled();
    expect(getByTestId("file-preview-pane").className).toContain("w-[60%]");
    expect(getByTestId("file-preview-pane").getAttribute("data-preview-kind")).toBe("table");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  });

  it("Stage 5 (2.2): cross-scope .docx открывается через readSpaceBlocks в w-[60%] (не readDocx), а шапка превью показывает бейджи и скрывает системные кнопки", async () => {
    const readDocx = vi.fn().mockRejectedValue(new Error("must not call readDocx for cross-scope .docx"));
    const readSpaceBlocks = vi.fn().mockImplementation(async (p: string) => ({
      ok: true,
      value: {
        path: p,
        mediaType: p.endsWith(".docx")
          ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          : "application/pdf",
        totalPages: 1,
        verified: true,
        expiresAt: "2099-09-01T00:00:00.000Z",
        blocks: [
          {
            blockIndex: 0,
            parentId: "b1",
            sectionPath: "Регламент",
            text: p.endsWith(".docx") ? "Порядок согласования скидок отдела продаж." : "Общий корпоративный стандарт.",
            anchor: p.endsWith(".docx") ? { kind: "doc", heading: "Регламент" } : { kind: "pdf", page: 1 },
          },
        ],
      },
    }));
    (globalThis as { megabrain?: unknown }).megabrain = {
      readDocx,
      readSpaceBlocks,
      markThreadRead: vi.fn().mockResolvedValue({ ok: true }),
      onEvent: () => () => {},
    };

    const deptDocxCitation: CitationRef = {
      index: 1,
      citationId: "cit-dept-docx",
      sourceId: "docs/sales-playbook.docx",
      scope: "dept:7",
      filePath: "docs/sales-playbook.docx",
      title: "sales-playbook.docx",
      snippet: "Порядок согласования скидок",
      anchor: { kind: "doc", heading: "Регламент", quote: "согласования скидок" },
      verified: true,
      level: "department",
      departmentName: "Продажи",
    };
    const coPdfCitation: CitationRef = {
      index: 2,
      citationId: "cit-co-pdf",
      sourceId: "docs/company-standard.pdf",
      scope: "company:acme",
      filePath: "docs/company-standard.pdf",
      title: "company-standard.pdf",
      snippet: "Общий корпоративный стандарт",
      anchor: { kind: "pdf", page: 1, quote: "корпоративный стандарт" },
      verified: true,
      level: "company",
    };

    const dialog: DialogState = {
      items: [
        {
          kind: "assistant",
          id: "a-s5",
          text: "См. регламент отдела [1] и стандарт компании [2].",
          final: true,
          citations: [deptDocxCitation, coPdfCitation],
        },
      ],
      tasks: {},
      approvals: {},
    };

    const { container, getAllByTestId, getByTestId, queryByTestId } = render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="thr_1"
        threadTitle="Обсуждение"
        spaceRole="owner"
        agents={[]}
        dialog={dialog}
        attachments={[]}
        online={true}
        onRemoveAttachment={() => {}}
        onSent={() => {}}
      />,
    );

    const chips = getAllByTestId("citation-chip");
    // 1) Cross-scope .docx routes to FileContentPane via readSpaceBlocks
    fireEvent.click(chips[0]!);
    await waitFor(() => expect(getByTestId("document-preview")).toBeTruthy());
    expect(readDocx).not.toHaveBeenCalled();
    expect(readSpaceBlocks).toHaveBeenCalledWith("docs/sales-playbook.docx", "spc_1", {
      sourceScope: "dept:7",
      threadId: "thr_1",
    });
    const docxPane = getByTestId("file-preview-pane");
    expect(docxPane.className).toContain("w-[60%]");
    expect(docxPane.textContent).toContain("Продажи");
    expect(docxPane.textContent).toContain("Проверено");
    expect(docxPane.textContent).toContain("01.09.2099");
    expect(queryByTestId("md-preview-open-external")).toBeNull();
    expect(queryByTestId("md-preview-save")).toBeNull();
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // 2) Company PDF citation opens PdfPagesPreviewPane with Company + Verified badges and without external/save buttons
    fireEvent.click(chips[1]!);
    await waitFor(() => expect(getByTestId("pdf-page-text")).toBeTruthy());
    const pdfPane = getByTestId("file-preview-pane");
    expect(pdfPane.className).toContain("w-[60%]");
    expect(pdfPane.textContent).toContain("Компания");
    expect(pdfPane.textContent).toContain("Проверено");
    expect(queryByTestId("md-preview-open-external")).toBeNull();
    expect(queryByTestId("md-preview-save")).toBeNull();
  });

  it("Stage 1 (3.3): пустая строка departmentName не рисует пустой бейдж, а просроченность без поля expired вычисляется по expiresAt", () => {
    const pastIso = "2020-01-01T00:00:00.000Z";
    const { container, queryByTestId, getByTestId } = render(
      <ContextMetaBadges
        level="department"
        scope="dept:7"
        departmentName=""
        verified={true}
        expiresAt={pastIso}
      />,
    );

    // Empty departmentName does not render an empty department badge.
    expect(queryByTestId("context-level-badge")).toBeNull();
    // Omitted `expired` is computed from `expiresAt` in the past: shows «Устарело» and hides «Проверено».
    expect(getByTestId("context-expired-badge").textContent).toContain("Устарело");
    expect(queryByTestId("context-verified-badge")).toBeNull();
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });
});
