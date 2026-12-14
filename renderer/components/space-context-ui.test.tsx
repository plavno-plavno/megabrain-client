import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CitationRef } from "../../src/shared/context";
import type { DialogState } from "../../src/shared/dialog";
import type { ApprovalView, UiEvent } from "../../src/shared/ui";
import { ApprovalScreen } from "./approval";
import { CodeEditor } from "./code-editor";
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
});
