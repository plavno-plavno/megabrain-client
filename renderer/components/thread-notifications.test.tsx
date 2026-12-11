import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyDialog, type DialogState } from "../../src/shared/dialog";
import type { MegabrainApi, SpaceSummary, ThreadSummary, UiEvent } from "@/lib/api";
import { SpacesNav } from "./spaces-nav";
import { SpaceWorkspace } from "./space-workspace";
import { SpaceThreadView } from "./space-thread";

describe("thread-notifications-and-receipts: UI уведомлений, счётчиков и статусов", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("thread-notifications-and-receipts: Открытие списка прочитавших по клику на галочки прочтения", async () => {
    const listThreadReaders = vi.fn(async () => ({
      ok: true as const,
      value: [{ userId: "user:2", readAt: "2026-12-11T10:05:00.000Z" }],
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { listThreadReaders };

    const dialog: DialogState = {
      ...emptyDialog(),
      otherReadWatermark: 3,
      items: [
        {
          kind: "user",
          id: "m-3",
          text: "Отправляю бюджет",
          status: "sent",
          seq: 3,
          ts: "2026-12-11T10:00:00.000Z",
          author: { kind: "user", id: "user:1", name: "Анна", role: "owner" },
        },
        {
          kind: "user",
          id: "m-4",
          text: "Ждёт прочтения",
          status: "sent",
          seq: 4,
          ts: "2026-12-11T10:02:00.000Z",
          author: { kind: "user", id: "user:1", name: "Анна", role: "owner" },
        },
      ],
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Финансы"
        spaceRole="owner"
        selfUserId="user:1"
        otherReadWatermark={3}
        lastReadSeq={4}
        members={[
          { userId: "user:1", name: "Анна", role: "owner", active: true },
          { userId: "user:2", name: "Борис", role: "editor", active: true },
        ]}
        agents={[]}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const readTick = screen.getByTestId("msg-status-read");
    expect(screen.getByTestId("msg-status-sent")).toBeTruthy();

    fireEvent.click(readTick);
    await waitFor(() => expect(listThreadReaders).toHaveBeenCalledWith({ spaceId: "spc_1", threadId: "th_1", seq: 3 }));
    const popover = await screen.findByTestId("readers-popover");
    expect(popover.textContent).toContain("Борис");
  });

  it("thread-notifications-and-receipts: Инкремент непрочитанных в неактивном треде и сброс по watermark с другого устройства", async () => {
    const spaces: SpaceSummary[] = [
      { id: "spc_1", title: "Продажи", description: "", status: "active", role: "editor", unreadCount: 0, activeRunsCount: 0 },
    ];
    const threads: ThreadSummary[] = [
      { id: "th_1", spaceId: "spc_1", title: "Первый", updatedAt: "2026-12-11T10:00:00.000Z", messageCount: 2, latestSeq: 2, lastReadSeq: 2, unreadCount: 0, notifyMode: "all" },
      { id: "th_2", spaceId: "spc_1", title: "Второй", updatedAt: "2026-12-11T09:00:00.000Z", messageCount: 1, latestSeq: 1, lastReadSeq: 1, unreadCount: 0, notifyMode: "all" },
    ];
    let emitEvent: ((e: UiEvent) => void) | undefined;

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpaces: async () => ({ ok: true, value: spaces }),
      getSpace: async () => ({
        ok: true,
        value: { id: "spc_1", title: "Продажи", description: "", status: "active", role: "editor", members: [], agents: [], connections: [] },
      }),
      listThreads: async () => ({ ok: true, value: threads }),
      openThread: async () => ({ ok: true, value: { streamKey: "space:spc_1:thread:th_1", dialog: emptyDialog() } }),
      closeThread: async () => ({ ok: true, value: undefined }),
      onEvent: (cb) => {
        emitEvent = cb;
        return () => undefined;
      },
    };

    const { rerender } = render(
      <>
        <SpacesNav online activeSpaceId="spc_1" canCreate unreadBySpace={{ spc_1: { unreadCount: 0, unreadMentions: 0 } }} onSelect={vi.fn()} />
        <SpaceWorkspace
          spaceId="spc_1"
          online
          selfUserId="user:1"
          dialogs={{}}
          attachments={[]}
          onThreadLoaded={vi.fn()}
          onRemoveAttachment={vi.fn()}
          onSent={vi.fn()}
        />
      </>,
    );

    await screen.findByText("Второй");

    emitEvent?.({
      kind: "thread.activity",
      event: {
        type: "thread.activity",
        spaceId: "spc_1",
        threadId: "th_2",
        seq: 2,
        messageId: "m-2",
        ts: "2026-12-11T10:10:00.000Z",
        author: { kind: "user", id: "user:2", name: "Борис" },
        preview: "@user:1 проверь заказ",
        mentionedUserIds: ["user:1"],
      },
    });
    rerender(
      <>
        <SpacesNav online activeSpaceId="spc_1" canCreate unreadBySpace={{ spc_1: { unreadCount: 1, unreadMentions: 1 } }} onSelect={vi.fn()} />
        <SpaceWorkspace
          spaceId="spc_1"
          online
          selfUserId="user:1"
          dialogs={{}}
          attachments={[]}
          onThreadLoaded={vi.fn()}
          onRemoveAttachment={vi.fn()}
          onSent={vi.fn()}
        />
      </>,
    );

    expect(await screen.findByTestId("thread-unread")).toBeTruthy();
    expect(screen.getByTestId("thread-unread").textContent).toBe("1");
    expect(screen.getByTestId("thread-mentions")).toBeTruthy();
    expect(screen.getByTestId("space-badge").textContent).toBe("1");
    expect(screen.getByTestId("space-mentions-badge")).toBeTruthy();

    // Resetting watermark from another device of the same user
    emitEvent?.({
      kind: "thread.read_watermark",
      event: {
        type: "thread.read_watermark",
        spaceId: "spc_1",
        threadId: "th_2",
        readerUserId: "user:1",
        readerLastReadSeq: 2,
        maxReadSeq: 2,
        maxReadByUser: "user:1",
        secondReadSeq: 1,
      },
    });

    await waitFor(() => expect(screen.queryByTestId("thread-unread")).toBeNull());
  });

  it("thread-notifications-and-receipts: Переключение режима уведомлений треда пользователем", async () => {
    const setThreadNotifyMode = vi.fn(async () => ({ ok: true as const, value: undefined }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getSpace: async () => ({
        ok: true,
        value: { id: "spc_1", title: "Продажи", description: "", status: "active", role: "editor", members: [], agents: [], connections: [] },
      }),
      listThreads: async () => ({
        ok: true,
        value: [{ id: "th_1", spaceId: "spc_1", title: "Первый", updatedAt: "2026-12-11T10:00:00.000Z", messageCount: 0, notifyMode: "all" }],
      }),
      openThread: async () => ({ ok: true, value: { streamKey: "space:spc_1:thread:th_1", dialog: emptyDialog() } }),
      closeThread: async () => ({ ok: true, value: undefined }),
      setThreadNotifyMode,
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

    const btn = await screen.findByTestId("thread-notify-mode");
    expect(btn.getAttribute("data-mode")).toBe("all");
    fireEvent.click(btn);
    expect(setThreadNotifyMode).toHaveBeenCalledWith({ spaceId: "spc_1", threadId: "th_1", mode: "mentions" });
    expect(btn.getAttribute("data-mode")).toBe("mentions");

    fireEvent.click(btn);
    expect(setThreadNotifyMode).toHaveBeenCalledWith({ spaceId: "spc_1", threadId: "th_1", mode: "muted" });
    expect(btn.getAttribute("data-mode")).toBe("muted");
  });

  it("thread-notifications-and-receipts: Разделитель непрочитанных, удержание позиции скролла и чтение во viewport с дебаунсом", async () => {
    vi.useFakeTimers();
    const markThreadRead = vi.fn(async () => ({ ok: true as const, value: undefined }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { markThreadRead };
    vi.spyOn(document, "hasFocus").mockReturnValue(true);

    const dialog: DialogState = {
      ...emptyDialog(),
      lastReadSeq: 1,
      items: [
        { kind: "user", id: "m-1", text: "Старое сообщение", status: "sent", seq: 1, author: { kind: "user", id: "user:2", name: "Борис" } },
        { kind: "user", id: "m-2", text: "Новое сообщение 1", status: "sent", seq: 2, author: { kind: "user", id: "user:2", name: "Борис" } },
        { kind: "user", id: "m-3", text: "Новое сообщение 2", status: "sent", seq: 3, author: { kind: "user", id: "user:2", name: "Борис" } },
      ],
    };

    const { rerender } = render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Финансы"
        spaceRole="editor"
        selfUserId="user:1"
        lastReadSeq={1}
        unreadMentions={1}
        members={[]}
        agents={[]}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    expect(screen.getByTestId("unread-divider").textContent).toContain("Непрочитанные сообщения");
    // Before the 400ms debounce elapses, markRead is not sent
    expect(markThreadRead).not.toHaveBeenCalled();

    vi.advanceTimersByTime(450);
    expect(markThreadRead).toHaveBeenCalledTimes(1);
    expect(markThreadRead).toHaveBeenCalledWith({ spaceId: "spc_1", threadId: "th_1", seq: 3 });

    // Simulate scrolling up (far from bottom) and another message arriving -> jump-to-bottom appears and markRead is not called
    const feed = screen.getByTestId("space-thread-feed") as HTMLDivElement;
    Object.defineProperty(feed, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(feed, "clientHeight", { value: 300, configurable: true });
    Object.defineProperty(feed, "scrollTop", { value: 100, configurable: true });
    fireEvent.scroll(feed);

    rerender(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Финансы"
        spaceRole="editor"
        selfUserId="user:1"
        lastReadSeq={3}
        unreadMentions={1}
        members={[]}
        agents={[]}
        dialog={{
          ...dialog,
          items: [
            ...dialog.items,
            { kind: "user", id: "m-4", text: "Ещё сообщение", status: "sent", seq: 4, author: { kind: "user", id: "user:2", name: "Борис" } },
          ],
        }}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    vi.advanceTimersByTime(500);
    expect(screen.getByTestId("jump-to-bottom")).toBeTruthy();
    expect(screen.getByTestId("jump-to-mention")).toBeTruthy();
    expect(markThreadRead).toHaveBeenCalledTimes(1);
  });
});
