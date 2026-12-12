import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DialogState } from "../../src/shared/dialog";
import { DocBlueprint, type DocxReadResult } from "../../src/shared/docx";
import type { SearchResults } from "../../src/shared/search";
import type { UiSnapshot } from "../../src/shared/ui";
import type { MegabrainApi } from "@/lib/api";
import { App } from "./app";
import { SpaceThreadView } from "./space-thread";

function makeDocxRead(title: string, bodyText: string): DocxReadResult {
  const blueprint = DocBlueprint.parse({
    version: 1,
    meta: { title },
    page: { size: "A4", orientation: "portrait", margins: "normal" },
    headerFooter: {},
    theme: "corporate",
    blocks: [
      { id: "b_1", type: "heading", level: 1, runs: [{ text: title }] },
      { id: "b_2", type: "paragraph", runs: [{ text: bodyText }] },
    ],
  });
  return {
    blueprint,
    sha256: "d".repeat(64),
    fidelity: "lossless",
    warnings: [],
    wordCount: 5,
    sectionsCount: 1,
    estimatedPages: 1,
    size: 2048,
  };
}

function makeSnapshot(dialog: DialogState): UiSnapshot {
  return {
    status: {
      session: { state: "signed_in", email: "user@example.com", userId: "user:42", ephemeral: false },
      connection: "online",
      policy: { allowRoots: false, canCreateSpace: true },
    },
    dialog,
    dialogs: { personal: dialog },
    roots: [],
    filesEnabled: true,
  };
}

describe("DOCX интеграция с личным диалогом, тредами Space, файлами и глобальным поиском (4.2)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("docx-editor-ui: Открытие документа Word из всех точек входа в правой 60-процентной сплит-панели", async () => {
    const readDocx = vi.fn(async (path: string) => ({
      ok: true as const,
      value: makeDocxRead(`Документ ${path}`, "Содержимое документа Word"),
    }));
    const listSpace = vi.fn(async (prefix?: string) => ({
      ok: true as const,
      value: [
        {
          path: `${prefix ?? "docs/"}sample.docx`,
          size: 2048,
          mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          createdAt: "2026-12-12T10:00:00Z",
          author: { user: "user:42" },
        },
      ],
    }));

    const dialog: DialogState = {
      items: [
        { kind: "user", id: "u1", text: "Проверь вложение", status: "sent", attachments: ["inbox/draft.docx"] },
        {
          kind: "tool",
          id: "t1",
          tool: "doc.create",
          outcome: "ok",
          artifact: {
            path: "artifacts/harness/r1/report.docx",
            title: "Готовый отчёт",
            mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            doc: { pageCount: 3, wordCount: 840, sectionsCount: 3, fidelity: "lossless", visualStatus: "passed" },
          },
        },
      ],
      tasks: {},
      approvals: {},
    };

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getState: async () => makeSnapshot(dialog),
      listConversations: async () => ({ ok: true, value: { currentId: "c1", conversations: [] } }),
      listSpaces: async () => ({ ok: true, value: [] }),
      syncUnread: async () => ({ ok: true, value: [] }),
      setActiveView: async () => undefined,
      listSpace,
      readDocx,
      onEvent: () => () => undefined,
    };

    render(<App />);

    // 1. From personal dialog artifact card
    const artifactBtn = await screen.findByTestId("artifact");
    expect(screen.getByTestId("artifact-doc-meta").textContent).toContain("Word · 3 стр. · 840 слов");
    fireEvent.click(artifactBtn);
    let pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-docx-editor")).toBe("true");
    await screen.findByTestId("docx-sheet");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("dialog-main")).toBeTruthy();

    // 2. From personal dialog sent attachment
    fireEvent.click(screen.getByTestId("sent-attachment"));
    await waitFor(() => expect(readDocx).toHaveBeenCalledWith("inbox/draft.docx", undefined));

    // 3. From personal SpaceFilesPage (inbox/, docs/, artifacts/)
    fireEvent.click(screen.getByTestId("nav-files"));
    const openInbox = await screen.findByTestId("space-open");
    fireEvent.click(openInbox);
    pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-docx-editor")).toBe("true");
    await screen.findByTestId("docx-sheet");
    expect(screen.getByTestId("space-files")).toBeTruthy();
  });

  it("docx-editor-ui: Подстановка ссылки на открытый документ в чат по кнопке Доработать с агентом", async () => {
    const readDocx = vi.fn(async (path: string) => ({
      ok: true as const,
      value: makeDocxRead("Отчёт", `Текст для ${path}`),
    }));
    const dialog: DialogState = {
      items: [
        {
          kind: "tool",
          id: "t1",
          tool: "doc.create",
          outcome: "ok",
          artifact: {
            path: "artifacts/harness/r1/memo.docx",
            title: "Записка",
            mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            doc: { pageCount: 2, wordCount: 400, sectionsCount: 2, fidelity: "lossless", visualStatus: "passed" },
          },
        },
      ],
      tasks: {},
      approvals: {},
    };

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getState: async () => makeSnapshot(dialog),
      listConversations: async () => ({ ok: true, value: { currentId: "c1", conversations: [] } }),
      listSpaces: async () => ({ ok: true, value: [] }),
      syncUnread: async () => ({ ok: true, value: [] }),
      setActiveView: async () => undefined,
      readDocx,
      onEvent: () => () => undefined,
    };

    // 1. Personal dialog: "Доработать с агентом" prefills left composer and keeps editor open
    const { unmount } = render(<App />);
    fireEvent.click(await screen.findByTestId("artifact"));
    await screen.findByTestId("docx-sheet");
    fireEvent.click(screen.getByTestId("docx-revise-with-agent"));
    const personalInput = screen.getByTestId("input") as HTMLTextAreaElement;
    expect(personalInput.value).toContain("artifacts/harness/r1/memo.docx");
    expect(document.activeElement).toBe(personalInput);
    expect(screen.getByTestId("file-preview-pane")).toBeTruthy();
    unmount();

    // 2. SpaceThreadView as editor: prefills thread composer and keeps editor open
    const rEditor = render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="thr_1"
        threadTitle="Обсуждение"
        spaceRole="editor"
        selfUserId="user:42"
        agents={[]}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByTestId("artifact"));
    await screen.findByTestId("docx-sheet");
    fireEvent.click(screen.getByTestId("docx-revise-with-agent"));
    const threadInput = screen.getByTestId("thread-input") as HTMLTextAreaElement;
    expect(threadInput.value).toContain("artifacts/harness/r1/memo.docx");
    expect(document.activeElement).toBe(threadInput);
    expect(screen.getByTestId("file-preview-pane")).toBeTruthy();
    rEditor.unmount();

    // 3. SpaceThreadView as viewer: button "Доработать с агентом" is hidden
    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="thr_1"
        threadTitle="Обсуждение"
        spaceRole="viewer"
        selfUserId="user:42"
        agents={[]}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByTestId("artifact"));
    await screen.findByTestId("docx-sheet");
    expect(screen.queryByTestId("docx-revise-with-agent")).toBeNull();
  });

  it("docx-editor-ui: Переход из глобального поиска к документу Word в 60-процентной сплит-панели с подсветкой", async () => {
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    const searchResults: SearchResults = {
      query: "Кварц",
      totalByCategory: { spaces: 0, chats: 0, threads: 0, files: 1 },
      hits: [
        {
          id: "hit-docx-1",
          kind: "file",
          scope: "personal",
          filePath: "docs/quartz-offer.docx",
          section: "docs/",
          mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          title: "Предложение Кварц",
          snippet: "Ключевое условие Кварц в документе Word",
          titleHighlights: [{ start: 12, end: 17 }],
          snippetHighlights: [{ start: 17, end: 22 }],
          updatedAt: "2026-12-12T10:00:00Z",
          score: 0.99,
        },
      ],
      hasMore: false,
    };

    const readDocx = vi.fn(async () => ({
      ok: true as const,
      value: makeDocxRead("Предложение", "Уникальный термин Кварц в тексте договора."),
    }));

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getState: async () => makeSnapshot({ items: [], tasks: {}, approvals: {} }),
      listConversations: async () => ({ ok: true, value: { currentId: "c1", conversations: [] } }),
      listSpaces: async () => ({ ok: true, value: [] }),
      syncUnread: async () => ({ ok: true, value: [] }),
      setActiveView: async () => undefined,
      listSpace: async () => ({ ok: true, value: [] }),
      getNotificationSettings: async () => ({
        ok: true,
        value: { email: null, phone: null, channel: "email" as const, whatsappAvailable: false, mailbox: null, mailProviders: [] },
      }),
      searchWorkspace: async () => ({ ok: true, value: searchResults }),
      readDocx,
      onEvent: () => () => undefined,
    };

    render(<App />);
    await screen.findByTestId("nav-search");

    // Open Cmd/Ctrl+K palette and search
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const searchInput = await screen.findByTestId("workspace-search-input");
    fireEvent.change(searchInput, { target: { value: "Кварц" } });

    const hitBtn = await screen.findByTestId("search-hit");
    fireEvent.click(hitBtn);

    // Palette closes immediately, DocxEditorPane opens in 60% split pane with highlighted match
    await waitFor(() => expect(screen.queryByTestId("workspace-search-dialog")).toBeNull());
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(pane.getAttribute("data-docx-editor")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();

    const sheet = await screen.findByTestId("docx-sheet");
    await waitFor(() => {
      const match = sheet.querySelector('[data-search-match="true"]');
      expect(match?.textContent).toBe("Кварц");
    });
    await waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ block: "center" }));
  });
});
