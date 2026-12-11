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
});
