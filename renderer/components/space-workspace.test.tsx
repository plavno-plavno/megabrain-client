import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyDialog } from "../../src/shared/dialog";
import { spaceStreamKey } from "../../src/shared/spaces";
import type { MegabrainApi, SpaceDetails, ThreadSummary } from "@/lib/api";
import { SpaceWorkspace } from "./space-workspace";

const sampleSpace = (role: "owner" | "editor" | "viewer" = "editor"): SpaceDetails => ({
  id: "spc_1",
  title: "Отдел продаж",
  description: "Совместная работа с CRM",
  status: "active",
  role,
  members: [{ userId: "user:42", name: "Ольга", active: true, role }],
  agents: [{ agentId: "sales-report", title: "Аналитик продаж", status: "active", currentVersion: 2 }],
  connections: [{ connectionId: "mcp_crm", title: "CRM ERP", kind: "mcp", status: "open", requiresApproval: true }],
});

describe("SpaceWorkspace", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("collaborative-spaces-ui: Переключение подразделов выбранного пространства", async () => {
    const listSpace = vi.fn(async () => ({ ok: true as const, value: [] }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getSpace: async () => ({ ok: true, value: sampleSpace("editor") }),
      listThreads: async () => ({
        ok: true,
        value: [{ id: "th_1", spaceId: "spc_1", title: "Общий", updatedAt: "2026-12-10T10:00:00Z", messageCount: 0 }],
      }),
      openThread: async ({ spaceId, threadId }) => ({ ok: true, value: { streamKey: spaceStreamKey(spaceId, threadId), dialog: emptyDialog() } }),
      closeThread: async () => ({ ok: true, value: undefined }),
      listSpace,
      onEvent: () => () => undefined,
    };

    render(
      <SpaceWorkspace
        spaceId="spc_1"
        online
        dialogs={{}}
        attachments={[]}
        onThreadLoaded={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    expect((await screen.findByTestId("space-title")).textContent).toBe("Отдел продаж");
    expect(screen.getByTestId("space-thread")).toBeTruthy();

    fireEvent.click(screen.getByTestId("space-tab-files"));
    expect(await screen.findByTestId("space-files")).toBeTruthy();
    expect(listSpace).toHaveBeenCalledWith("inbox/", "spc_1");

    fireEvent.click(screen.getByTestId("space-tab-roster"));
    expect(await screen.findByTestId("space-roster")).toBeTruthy();

    fireEvent.click(screen.getByTestId("space-tab-members"));
    expect(await screen.findByTestId("space-members")).toBeTruthy();

    fireEvent.click(screen.getByTestId("space-tab-threads"));
    expect(await screen.findByTestId("space-thread")).toBeTruthy();
  });

  it("collaborative-spaces-ui: Создание нового треда и переход между тредами", async () => {
    let threads: ThreadSummary[] = [{ id: "th_1", spaceId: "spc_1", title: "Общий", updatedAt: "2026-12-10T10:00:00Z", messageCount: 1 }];
    const openThread = vi.fn(async ({ spaceId, threadId }: { spaceId: string; threadId: string }) => ({
      ok: true as const,
      value: { streamKey: spaceStreamKey(spaceId, threadId), dialog: emptyDialog() },
    }));
    const closeThread = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const createThread = vi.fn(async ({ spaceId, title }: { spaceId: string; title: string }) => {
      const next: ThreadSummary = { id: "th_new", spaceId, title, updatedAt: "2026-12-10T10:05:00Z", messageCount: 0 };
      threads = [...threads, next];
      return { ok: true as const, value: next };
    });

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getSpace: async () => ({ ok: true, value: sampleSpace("editor") }),
      listThreads: async () => ({ ok: true, value: threads }),
      openThread,
      closeThread,
      createThread,
    };

    render(
      <SpaceWorkspace
        spaceId="spc_1"
        online
        dialogs={{}}
        attachments={[]}
        onThreadLoaded={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    await screen.findByTestId("thread-create-form");
    await waitFor(() => expect(openThread).toHaveBeenCalledWith({ spaceId: "spc_1", threadId: "th_1" }));

    fireEvent.change(screen.getByTestId("thread-create-title"), { target: { value: "Сделка Q4" } });
    fireEvent.click(screen.getByTestId("thread-create-submit"));

    await waitFor(() => expect(createThread).toHaveBeenCalledWith({ spaceId: "spc_1", title: "Сделка Q4" }));
    await waitFor(() => expect(openThread).toHaveBeenCalledWith({ spaceId: "spc_1", threadId: "th_new" }));
    expect(closeThread).toHaveBeenCalledWith({ spaceId: "spc_1", threadId: "th_1" });
    expect((await screen.findByTestId("thread-title")).textContent).toBe("Сделка Q4");

    const threadBtns = screen.getAllByTestId("thread-item");
    fireEvent.click(threadBtns[0]!);
    await waitFor(() => expect(openThread).toHaveBeenCalledWith({ spaceId: "spc_1", threadId: "th_1" }));
  });

  it("переключает треды в компактном меню, сохраняя текст и адресата каждого черновика", async () => {
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getSpace: async () => ({ ok: true, value: sampleSpace() }),
      listThreads: async () => ({
        ok: true,
        value: ["Общий", "Продажи"].map((title, i) => ({
          id: "th_" + i, spaceId: "spc_1", title, updatedAt: "2026-12-10T10:00:00Z", messageCount: 0,
        })),
      }),
      openThread: async ({ spaceId, threadId }) => ({ ok: true, value: { streamKey: spaceStreamKey(spaceId, threadId), dialog: emptyDialog() } }),
      closeThread: async () => ({ ok: true, value: undefined }),
    };
    const props = {
      spaceId: "spc_1", online: true, dialogs: {}, attachments: [],
      onThreadLoaded: vi.fn(), onRemoveAttachment: vi.fn(), onSent: vi.fn(),
    };
    const { rerender } = render(<SpaceWorkspace {...props} compact />);
    const picker = await screen.findByRole("combobox", { name: "Треды" });
    expect(screen.getByTestId("thread-list").closest("[hidden]")).toBeTruthy();
    const input = screen.getByTestId("thread-input") as HTMLTextAreaElement;
    expect(input.classList.contains("text-[17px]")).toBe(true);
    expect(screen.getByTestId("thread-composer").classList.contains("max-w-chat")).toBe(true);
    fireEvent.change(input, { target: { value: "Мой черновик" } });
    fireEvent.keyDown(input, { key: "Control" });
    fireEvent.keyUp(input, { key: "Control" });
    expect(screen.getByTestId("agent-target-badge")).toBeTruthy();
    fireEvent.change(picker, { target: { value: "th_1" } });
    expect(input.value).toBe("");
    expect(screen.queryByTestId("agent-target-badge")).toBeNull();
    fireEvent.change(picker, { target: { value: "th_0" } });
    rerender(<SpaceWorkspace {...props} />);
    expect(screen.queryByTestId("thread-picker")).toBeNull();
    expect(screen.getByTestId("thread-list").closest("[hidden]")).toBeNull();
    expect(screen.getByTestId("thread-title").textContent).toBe("Общий");
    expect(screen.getByTestId("thread-input")).toBe(input);
    expect(input.value).toBe("Мой черновик");
    expect(screen.getByTestId("agent-target-badge")).toBeTruthy();
  });

  it("показывает ошибку при неуспешной загрузке списка тредов", async () => {
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getSpace: async () => ({ ok: true, value: sampleSpace("editor") }),
      listThreads: async () => ({ ok: false, error: { code: "unavailable", message: "Шлюз недоступен" } }),
    };

    render(
      <SpaceWorkspace
        spaceId="spc_1"
        online
        dialogs={{}}
        attachments={[]}
        onThreadLoaded={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    expect((await screen.findByTestId("space-error")).textContent).toBe("Шлюз недоступен");
  });

  it("позволяет создать тред кнопкой + даже без введённого заголовка и не застревает при ошибке", async () => {
    let failNext = false;
    const createThread = vi.fn(async ({ spaceId, title }: { spaceId: string; title: string }) => {
      if (failNext) return { ok: false as const, error: { code: "unavailable", message: "Шлюз занят" } };
      return {
        ok: true as const,
        value: { id: "th_default", spaceId, title, updatedAt: "2026-12-10T10:10:00Z", messageCount: 0 },
      };
    });
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getSpace: async () => ({ ok: true, value: sampleSpace("editor") }),
      listThreads: async () => ({
        ok: true,
        value: [{ id: "th_1", spaceId: "spc_1", title: "Первый тред", updatedAt: "2026-12-10T10:00:00Z", messageCount: 0 }],
      }),
      openThread: async ({ spaceId, threadId }) => ({
        ok: true,
        value: { streamKey: spaceStreamKey(spaceId, threadId), dialog: emptyDialog() },
      }),
      closeThread: async () => ({ ok: true, value: undefined }),
      createThread,
    };

    render(
      <SpaceWorkspace
        spaceId="spc_1"
        online
        dialogs={{}}
        attachments={[]}
        onThreadLoaded={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const btn = await screen.findByTestId("thread-create-submit");
    expect((btn as HTMLButtonElement).disabled).toBe(false);

    failNext = true;
    fireEvent.click(btn);
    expect((await screen.findByTestId("space-error")).textContent).toBe("Шлюз занят");
    expect((screen.getByTestId("thread-create-submit") as HTMLButtonElement).disabled).toBe(false);

    failNext = false;
    fireEvent.click(screen.getByTestId("thread-create-submit"));
    await waitFor(() => expect(createThread).toHaveBeenCalledWith({ spaceId: "spc_1", title: "Новый тред #2" }));
    const titles = screen.getAllByTestId("thread-item").map((el) => el.textContent);
    expect(titles[0]).toContain("Новый тред #2");
  });

  it("позволяет удалить тред с подтверждением (owner/editor) и скрывает удаление для viewer", async () => {
    const deleteThread = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const openThread = vi.fn(async ({ spaceId, threadId }: { spaceId: string; threadId: string }) => ({
      ok: true as const,
      value: { streamKey: spaceStreamKey(spaceId, threadId), dialog: emptyDialog() },
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getSpace: async () => ({ ok: true, value: sampleSpace("editor") }),
      listThreads: async () => ({
        ok: true,
        value: [
          { id: "th_1", spaceId: "spc_1", title: "Первый", updatedAt: "2026-12-10T10:00:00Z", messageCount: 0 },
          { id: "th_2", spaceId: "spc_1", title: "Второй", updatedAt: "2026-12-10T10:05:00Z", messageCount: 0 },
        ],
      }),
      openThread,
      closeThread: async () => ({ ok: true, value: undefined }),
      deleteThread,
    };

    render(
      <SpaceWorkspace
        spaceId="spc_1"
        online
        dialogs={{}}
        attachments={[]}
        onThreadLoaded={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const deleteBtns = await screen.findAllByTestId("thread-delete");
    expect(deleteBtns).toHaveLength(2);

    fireEvent.click(deleteBtns[0]!);
    expect(screen.getByTestId("thread-delete-box")).toBeTruthy();
    fireEvent.click(screen.getByTestId("thread-delete-cancel"));
    expect(screen.queryByTestId("thread-delete-box")).toBeNull();
    expect(deleteThread).not.toHaveBeenCalled();

    fireEvent.click(screen.getAllByTestId("thread-delete")[0]!);
    fireEvent.click(screen.getByTestId("thread-delete-confirm"));

    await waitFor(() => expect(deleteThread).toHaveBeenCalledWith({ spaceId: "spc_1", threadId: "th_1" }));
    await waitFor(() => expect(screen.getAllByTestId("thread-item")).toHaveLength(1));
    expect((await screen.findByTestId("thread-title")).textContent).toBe("Второй");

    cleanup();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getSpace: async () => ({ ok: true, value: sampleSpace("viewer") }),
      listThreads: async () => ({
        ok: true,
        value: [{ id: "th_1", spaceId: "spc_1", title: "Первый", updatedAt: "2026-12-10T10:00:00Z", messageCount: 0 }],
      }),
      openThread,
      closeThread: async () => ({ ok: true, value: undefined }),
      deleteThread,
    };

    render(
      <SpaceWorkspace
        spaceId="spc_1"
        online
        dialogs={{}}
        attachments={[]}
        onThreadLoaded={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    await screen.findByTestId("thread-item");
    expect(screen.queryAllByTestId("thread-delete")).toEqual([]);
  });

  it("workspace-search-ui: Открытие HTML-артефакта пространства в сплит-панели с отчетом проверки", async () => {
    const openPagePreview = vi.fn(async () => ({
      ok: true as const,
      value: { previewId: "p-0123456789abcdef", electronVersion: "45.7.0", sha256: "a".repeat(64), bytes: 2048 },
    }));
    const readPageReport = vi.fn(async () => ({
      ok: true as const,
      value: { status: "passed" as const, kind: "presentation", build: { electron: "45.7.0" } },
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getSpace: async () => ({ ok: true, value: sampleSpace("editor") }),
      listThreads: async () => ({ ok: true, value: [] }),
      listSpace: async (prefix) => ({
        ok: true,
        value:
          prefix === "artifacts/"
            ? [
                {
                  path: "artifacts/page-builder/r1/deck.html",
                  size: 2048,
                  mediaType: "text/html",
                  createdAt: "2026-12-11T10:00:00Z",
                  author: { user: "user:1", agent: "page-builder" },
                },
                {
                  path: "artifacts/page-builder/r1/deck.report.json",
                  size: 512,
                  mediaType: "application/json",
                  createdAt: "2026-12-11T10:00:01Z",
                  author: { user: "user:1", agent: "page-builder" },
                },
              ]
            : [],
      }),
      openPagePreview,
      readPageReport,
      setPagePreviewBounds: vi.fn(async () => true),
      setPagePreviewVisible: vi.fn(async () => true),
      closePagePreview: vi.fn(async () => true),
      onEvent: () => () => undefined,
    };

    render(
      <SpaceWorkspace
        spaceId="spc_1"
        online
        dialogs={{}}
        attachments={[]}
        targetFile={{
          nonce: 7,
          path: "artifacts/page-builder/r1/deck.html",
          section: "artifacts/",
          reportPath: "artifacts/page-builder/r1/deck.report.json",
          searchQuery: "слайд",
        }}
        onThreadLoaded={vi.fn()}
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("space-tab-files").getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(screen.getByTestId("space-section-artifacts").getAttribute("aria-selected")).toBe("true"));
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(openPagePreview).toHaveBeenCalledWith({
        path: "artifacts/page-builder/r1/deck.html",
        spaceId: "spc_1",
        reportPath: "artifacts/page-builder/r1/deck.report.json",
      }),
    );
    expect(screen.getByTestId("html-mode-report")).toBeTruthy();
    expect(await screen.findByTestId("html-status-badge")).toBeTruthy();
  });
});
