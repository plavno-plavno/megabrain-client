import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { emptyDialog, type DialogState } from "../../src/shared/dialog";
import { spaceStreamKey } from "../../src/shared/spaces";
import { App } from "@/components/app";
import type {
  MegabrainApi,
  Result,
  SearchContextInput,
  SearchContextResult,
  SearchHit,
  SearchQueryInput,
  SearchResults,
  ShownMessage,
  UiEvent,
  UiSnapshot,
} from "@/lib/api";

function setupApp(opts: {
  initialDialog?: DialogState;
  hits?: readonly SearchHit[];
  switchConversation?: MegabrainApi["switchConversation"];
  getSearchContext?: MegabrainApi["getSearchContext"];
  openThread?: MegabrainApi["openThread"];
}) {
  const listeners = new Set<(e: UiEvent) => void>();
  const emit = (e: UiEvent) => {
    for (const fn of [...listeners]) fn(e);
  };

  const snapshot: UiSnapshot = {
    status: {
      session: { state: "signed_in", userId: "user:42", email: "user@example.org", ephemeral: false },
      connection: "online",
      policy: { allowRoots: true, canCreateSpace: true },
    },
    dialog: opts.initialDialog ?? emptyDialog(),
    roots: [],
    filesEnabled: true,
  };

  const switchConversation = vi.fn(
    opts.switchConversation ??
      (async (conversationId?: string): Promise<Result<{ conversationId: string; messages?: ShownMessage[] }>> => ({
        ok: true,
        value: { conversationId: conversationId ?? "conv-1", messages: [] },
      })),
  );
  const getSearchContext = vi.fn(
    opts.getSearchContext ??
      (async (req: SearchContextInput): Promise<Result<SearchContextResult>> => ({
        ok: true,
        value: {
          scope: req.scope,
          ...(req.spaceId ? { spaceId: req.spaceId } : {}),
          ...(req.conversationId ? { conversationId: req.conversationId } : {}),
          ...(req.threadId ? { threadId: req.threadId } : {}),
          focusMessageId: req.messageId,
          messages: [{ role: "assistant", id: req.messageId, text: "Исторический ответ" }],
          hasOlder: true,
          hasNewer: true,
        },
      })),
  );
  const openThread = vi.fn(
    opts.openThread ??
      (async ({ spaceId, threadId }: { spaceId: string; threadId: string }) => ({
        ok: true as const,
        value: { streamKey: spaceStreamKey(spaceId, threadId), dialog: emptyDialog() },
      })),
  );

  const api: Partial<MegabrainApi> = {
    getState: async () => snapshot,
    onEvent: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    listConversations: async () => ({ ok: true, value: { currentId: "conv-active", conversations: [] } }),
    switchConversation,
    listSpaces: async () => ({
      ok: true,
      value: [{ id: "spc_alpha", title: "Проект Альфа", description: "", status: "active", role: "owner", unreadCount: 0, activeRunsCount: 0 }],
    }),
    getSpace: async (spaceId) => ({
      ok: true,
      value: {
        id: spaceId,
        title: "Проект Альфа",
        description: "",
        status: "active",
        role: "owner",
        members: [{ userId: "user:42", name: "Анна", active: true, role: "owner" }],
        agents: [],
        connections: [],
      },
    }),
    listThreads: async (spaceId) => ({
      ok: true,
      value: [
        { id: "thr_1", spaceId, title: "Общий тред", updatedAt: "2026-12-10T10:00:00Z", messageCount: 2 },
        { id: "thr_2", spaceId, title: "Релиз Q4", updatedAt: "2026-12-10T12:00:00Z", messageCount: 5 },
      ],
    }),
    openThread,
    closeThread: async () => ({ ok: true, value: undefined }),
    listSpace: async () => ({ ok: true, value: [] }),
    getNotificationSettings: async () => ({
      ok: true,
      value: { email: null, phone: null, channel: "email", whatsappAvailable: false, mailbox: null, mailProviders: [] },
    }),
    syncUnread: async () => ({ ok: true, value: [] }),
    setActiveView: async () => undefined,
    searchWorkspace: vi.fn(
      async (req: SearchQueryInput): Promise<Result<SearchResults>> => ({
        ok: true,
        value: {
          query: req.query,
          totalByCategory: { spaces: 1, chats: 1, threads: 1, files: 0 },
          hits: [...(opts.hits ?? [])],
          hasMore: false,
        },
      }),
    ),
    getSearchContext,
  };

  (globalThis as { megabrain?: unknown }).megabrain = api;
  const view = render(<App />);
  return { view, emit, switchConversation, getSearchContext, openThread };
}

async function openAndPickHit(query: string, hitIndex = 0) {
  fireEvent.keyDown(window, { key: "k", code: "KeyK", ctrlKey: true });
  const input = await screen.findByTestId("workspace-search-input");
  fireEvent.change(input, { target: { value: query } });
  const hits = await screen.findAllByTestId("search-hit");
  fireEvent.click(hits[hitIndex]!);
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (globalThis as { megabrain?: unknown }).megabrain;
});

describe("Единый контроллер навигации NavTarget (4.1)", () => {
  it("workspace-search-ui: Переход к личному сообщению с прокруткой в центр и подсветкой", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const targetMessages: ShownMessage[] = [
      { role: "user", id: "pm-1", text: "Первое сообщение" },
      { role: "assistant", id: "pm-2", text: "Найденный ответ про бюджет" },
      { role: "user", id: "pm-3", text: "Последнее сообщение" },
    ];

    const emitRef: { current?: (e: UiEvent) => void } = {};
    const { emit, switchConversation } = setupApp({
      hits: [
        {
          id: "hit-pm-2",
          kind: "personal_message",
          scope: "personal",
          conversationId: "conv-budget",
          conversationTitle: "Бюджет",
          messageId: "pm-2",
          title: "Бюджет",
          snippet: "Найденный ответ про бюджет",
          titleHighlights: [],
          snippetHighlights: [{ start: 20, end: 26 }],
          updatedAt: "2026-12-10T10:00:00Z",
          score: 1,
        },
      ],
      switchConversation: async (cid) => {
        emitRef.current?.({
          kind: "dialog",
          event: { type: "stream.snapshot", cursor: "c-1", messages: targetMessages, pendingApprovals: [], tasks: [] },
        });
        return { ok: true, value: { conversationId: cid ?? "conv-budget", messages: targetMessages } };
      },
    });
    emitRef.current = emit;

    await screen.findByTestId("nav-files");
    fireEvent.click(screen.getByTestId("nav-files"));
    scrollIntoView.mockClear();

    await openAndPickHit("бюджет");

    // Palette closes, conversation switches, message scrolls to center with highlight pulse
    await waitFor(() => expect(screen.queryByTestId("workspace-search-dialog")).toBeNull());
    expect(switchConversation).toHaveBeenCalledWith("conv-budget");

    const targetNode = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-message-id="pm-2"]');
      expect(el?.dataset.searchHighlighted).toBe("true");
      return el!;
    });
    expect(targetNode).toBeTruthy();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    expect(scrollIntoView).not.toHaveBeenCalledWith({ block: "end" });
  });

  it("workspace-search-ui: Открытие исторического контекста для старого личного сообщения", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const emitRef: { current?: (e: UiEvent) => void } = {};
    const recentOnly: ShownMessage[] = [{ role: "user", id: "pm-1500", text: "Свежее сообщение" }];

    const { emit, getSearchContext } = setupApp({
      hits: [
        {
          id: "hit-old-pm",
          kind: "personal_message",
          scope: "personal",
          conversationId: "conv-long",
          conversationTitle: "Долгий диалог",
          messageId: "pm-12",
          seq: 12,
          title: "Долгий диалог",
          snippet: "Очень старое сообщение",
          titleHighlights: [],
          snippetHighlights: [],
          updatedAt: "2026-01-01T10:00:00Z",
          score: 0.8,
        },
      ],
      switchConversation: async (cid) => {
        emitRef.current?.({
          kind: "dialog",
          event: { type: "stream.snapshot", cursor: "c-9", messages: recentOnly, pendingApprovals: [], tasks: [] },
        });
        return { ok: true, value: { conversationId: cid ?? "conv-long", messages: recentOnly } };
      },
      getSearchContext: async () => ({
        ok: true,
        value: {
          scope: "personal",
          conversationId: "conv-long",
          focusMessageId: "pm-12",
          messages: [
            { role: "user", id: "pm-11", text: "Контекст до" },
            { role: "assistant", id: "pm-12", text: "Очень старое сообщение" },
          ],
          hasOlder: true,
          hasNewer: true,
        },
      }),
    });
    emitRef.current = emit;

    await screen.findByTestId("nav-dialog");
    await openAndPickHit("старое");

    await waitFor(() => expect(getSearchContext).toHaveBeenCalledWith(expect.objectContaining({ scope: "personal", conversationId: "conv-long", messageId: "pm-12" })));
    const banner = await screen.findByTestId("historical-context-banner");
    expect(banner.dataset.reason).toBe("old");
    expect(screen.getByTestId("historical-has-older")).toBeTruthy();
    expect(screen.getByTestId("historical-has-newer")).toBeTruthy();
    expect(screen.getByTestId("historical-composer-locked")).toBeTruthy();

    await waitFor(() => {
      const focused = document.querySelector<HTMLElement>('[data-message-id="pm-12"]');
      expect(focused?.dataset.searchHighlighted).toBe("true");
    });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });

    // Clicking "Вернуться к последним" closes historical context and restores live feed
    fireEvent.click(screen.getByTestId("historical-context-return"));
    await waitFor(() => expect(screen.queryByTestId("historical-context-banner")).toBeNull());
    expect(screen.getByText("Свежее сообщение")).toBeTruthy();
  });

  it("workspace-search-ui: Открытие исторического контекста при занятости персонального агента", async () => {
    const activeDialog: DialogState = {
      ...emptyDialog(),
      items: [{ kind: "user", id: "cur-1", text: "Текущая задача выполняется", status: "sent" }],
    };

    const { getSearchContext } = setupApp({
      initialDialog: activeDialog,
      hits: [
        {
          id: "hit-conflict",
          kind: "personal_message",
          scope: "personal",
          conversationId: "conv-other",
          conversationTitle: "Архивный чат",
          messageId: "other-m-5",
          title: "Архивный чат",
          snippet: "Ответ из другого диалога",
          titleHighlights: [],
          snippetHighlights: [],
          updatedAt: "2026-11-10T10:00:00Z",
          score: 0.9,
        },
      ],
      switchConversation: async () => ({ ok: false, error: { code: "conflict", message: "active run in progress" } }),
      getSearchContext: async () => ({
        ok: true,
        value: {
          scope: "personal",
          conversationId: "conv-other",
          focusMessageId: "other-m-5",
          messages: [{ role: "assistant", id: "other-m-5", text: "Ответ из другого диалога" }],
          hasOlder: false,
          hasNewer: false,
        },
      }),
    });

    await screen.findByText("Текущая задача выполняется");
    await openAndPickHit("другого");

    await waitFor(() => expect(getSearchContext).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "conv-other", messageId: "other-m-5" })));
    const banner = await screen.findByTestId("historical-context-banner");
    expect(banner.dataset.reason).toBe("conflict");
    expect(screen.getByText("Ответ из другого диалога")).toBeTruthy();

    // Returning restores active dialog intact without losing its messages
    fireEvent.click(screen.getByTestId("historical-context-return"));
    await waitFor(() => expect(screen.queryByTestId("historical-context-banner")).toBeNull());
    expect(screen.getByText("Текущая задача выполняется")).toBeTruthy();
  });

  it("workspace-search-ui: Переход к пространству и треду из результатов поиска", async () => {
    const { openThread } = setupApp({
      hits: [
        {
          id: "hit-space",
          kind: "space",
          scope: "space",
          spaceId: "spc_alpha",
          spaceTitle: "Проект Альфа",
          spaceRole: "owner",
          title: "Проект Альфа",
          snippet: "Рабочее пространство",
          titleHighlights: [],
          snippetHighlights: [],
          updatedAt: "2026-12-10T10:00:00Z",
          score: 1,
        },
        {
          id: "hit-thread",
          kind: "thread",
          scope: "space",
          spaceId: "spc_alpha",
          spaceTitle: "Проект Альфа",
          threadId: "thr_2",
          threadTitle: "Релиз Q4",
          title: "Релиз Q4",
          snippet: "Обсуждение релиза",
          titleHighlights: [],
          snippetHighlights: [],
          updatedAt: "2026-12-10T12:00:00Z",
          score: 0.95,
        },
      ],
    });

    await screen.findByTestId("nav-dialog");
    await openAndPickHit("Альфа", 0);
    await waitFor(() => expect(screen.queryByTestId("workspace-search-dialog")).toBeNull());
    expect((await screen.findByTestId("space-title")).textContent).toBe("Проект Альфа");

    // Pick thread result -> opens threads tab and selects thr_2
    await openAndPickHit("Релиз", 1);
    await waitFor(() => expect(openThread).toHaveBeenCalledWith({ spaceId: "spc_alpha", threadId: "thr_2" }));
    expect((await screen.findByTestId("thread-title")).textContent).toBe("Релиз Q4");
  });

  it("workspace-search-ui: Переход к сообщению треда с прокруткой в центр и подсветкой", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const threadDialog: DialogState = {
      ...emptyDialog(),
      items: [
        { kind: "user", id: "tm-1", text: "Начало треда", status: "sent", seq: 1 },
        { kind: "assistant", id: "tm-2", text: "Ключевое решение Q4", final: true, seq: 2 },
        { kind: "user", id: "tm-3", text: "Принято", status: "sent", seq: 3 },
      ],
    };

    setupApp({
      hits: [
        {
          id: "hit-tm-2",
          kind: "thread_message",
          scope: "space",
          spaceId: "spc_alpha",
          spaceTitle: "Проект Альфа",
          threadId: "thr_2",
          threadTitle: "Релиз Q4",
          messageId: "tm-2",
          seq: 2,
          title: "Релиз Q4",
          snippet: "Ключевое решение Q4",
          titleHighlights: [],
          snippetHighlights: [{ start: 9, end: 16 }],
          updatedAt: "2026-12-10T12:00:00Z",
          score: 1,
        },
      ],
      openThread: async ({ spaceId, threadId }) => ({
        ok: true,
        value: { streamKey: spaceStreamKey(spaceId, threadId), dialog: threadDialog },
      }),
    });

    await screen.findByTestId("nav-dialog");
    scrollIntoView.mockClear();
    await openAndPickHit("решение");

    await waitFor(() => expect(screen.queryByTestId("workspace-search-dialog")).toBeNull());
    const targetNode = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-message-id="tm-2"]');
      expect(el?.dataset.searchHighlighted).toBe("true");
      return el!;
    });
    expect(targetNode).toBeTruthy();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
    expect(scrollIntoView).not.toHaveBeenCalledWith({ block: "end" });
  });

  it("workspace-search-ui: Открытие исторического контекста для старого сообщения треда", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const newerThreadDialog: DialogState = {
      ...emptyDialog(),
      items: [{ kind: "user", id: "tm-1500", text: "Новое сообщение треда", status: "sent", seq: 1500 }],
    };

    const { getSearchContext } = setupApp({
      hits: [
        {
          id: "hit-old-tm",
          kind: "thread_message",
          scope: "space",
          spaceId: "spc_alpha",
          spaceTitle: "Проект Альфа",
          threadId: "thr_2",
          threadTitle: "Релиз Q4",
          messageId: "tm-15",
          seq: 15,
          title: "Релиз Q4",
          snippet: "Старое сообщение треда",
          titleHighlights: [],
          snippetHighlights: [],
          updatedAt: "2026-02-01T10:00:00Z",
          score: 0.7,
        },
      ],
      openThread: async ({ spaceId, threadId }) => ({
        ok: true,
        value: { streamKey: spaceStreamKey(spaceId, threadId), dialog: newerThreadDialog },
      }),
      getSearchContext: async () => ({
        ok: true,
        value: {
          scope: "space",
          spaceId: "spc_alpha",
          threadId: "thr_2",
          focusMessageId: "tm-15",
          messages: [
            { role: "user", id: "tm-14", text: "Перед ним", seq: 14 },
            { role: "assistant", id: "tm-15", text: "Старое сообщение треда", seq: 15 },
          ],
          hasOlder: true,
          hasNewer: true,
        },
      }),
    });

    await screen.findByTestId("nav-dialog");
    await openAndPickHit("старое");

    await waitFor(() =>
      expect(getSearchContext).toHaveBeenCalledWith(
        expect.objectContaining({ scope: "space", spaceId: "spc_alpha", threadId: "thr_2", messageId: "tm-15", seq: 15 }),
      ),
    );
    expect(await screen.findByTestId("historical-context-banner")).toBeTruthy();
    await waitFor(() => {
      const focused = document.querySelector<HTMLElement>('[data-message-id="tm-15"]');
      expect(focused?.dataset.searchHighlighted).toBe("true");
    });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });

    fireEvent.click(screen.getByTestId("historical-context-return"));
    await waitFor(() => expect(screen.queryByTestId("historical-context-banner")).toBeNull());
    expect(screen.getByText("Новое сообщение треда")).toBeTruthy();
  });

  it("workspace-search-ui: Фокусировка сообщения треда при переходе из системного уведомления", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const threadDialog: DialogState = {
      ...emptyDialog(),
      items: [
        { kind: "user", id: "notif-1", text: "Обычное сообщение", status: "sent", seq: 1 },
        { kind: "user", id: "notif-2", text: "@user:42 срочно посмотри", status: "sent", seq: 2 },
      ],
    };

    const { emit } = setupApp({
      openThread: async ({ spaceId, threadId }) => ({
        ok: true,
        value: { streamKey: spaceStreamKey(spaceId, threadId), dialog: threadDialog },
      }),
    });

    await screen.findByTestId("nav-dialog");
    scrollIntoView.mockClear();

    act(() => {
      emit({ kind: "navigate", spaceId: "spc_alpha", threadId: "thr_2", focusMessageId: "notif-2" });
    });

    const focused = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-message-id="notif-2"]');
      expect(el?.dataset.searchHighlighted).toBe("true");
      return el!;
    });
    expect(focused).toBeTruthy();
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
  });
});

describe("Atlas navigation", () => {
  const prompt = async (text:string) => {
    const field=await screen.findByTestId("input");
    fireEvent.change(field,{target:{value:text}});
    fireEvent.submit(screen.getByTestId("composer"));
  };
  it("opens a thread from the personal composer and highlights it",async()=>{
    Element.prototype.scrollIntoView=vi.fn();
    const {openThread}=setupApp({});
    expect(screen.queryByTestId("atlas-nav")).toBeNull();
    await prompt("Атлас, открой #Релиз Q4");
    await waitFor(()=>expect(openThread).toHaveBeenCalledWith({spaceId:"spc_alpha",threadId:"thr_2"}));
    await waitFor(()=>expect(document.querySelector('[data-thread-id="thr_2"]')?.getAttribute("data-atlas-highlight")).toBe("true"));
    fireEvent.click(screen.getByTestId("atlas-back"));
    expect((await screen.findByTestId("input") as HTMLTextAreaElement).value).toBe("");
  });
  it.each(["ты можешь меня перекниуть в новый диалог отсюда", "@Атлас, перекинь меня в новый диалог", "Открой мне новый диалог"])("opens a fresh conversation without publishing the request: %s",async text=>{
    const {switchConversation}=setupApp({});
    await prompt("Открой тред Релиз Q4");
    const field=await screen.findByTestId("thread-input");
    const client=(globalThis as unknown as {megabrain:MegabrainApi}).megabrain;
    const send = vi.fn(); client.sendMessage=send;
    fireEvent.change(field,{target:{value:text}});
    fireEvent.submit(screen.getByTestId("thread-composer"));
    const input=await screen.findByTestId("input") as HTMLTextAreaElement;
    expect(switchConversation).toHaveBeenCalledExactlyOnceWith();
    expect(send).not.toHaveBeenCalled();
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    fireEvent.click(screen.getByTestId("atlas-back"));
    expect((await screen.findByTestId("thread-input") as HTMLTextAreaElement).value).toBe("");
  });
  it("handles a failed switch locally and retains the unsent request",async()=>{
    const {switchConversation}=setupApp({switchConversation:async()=>({ok:false,error:{code:"conflict",message:"busy"}})});
    await prompt("Открой тред Релиз Q4");
    const field=await screen.findByTestId("thread-input") as HTMLTextAreaElement;
    const client=(globalThis as unknown as {megabrain:MegabrainApi}).megabrain;
    const send=vi.fn();client.sendMessage=send;
    fireEvent.change(field,{target:{value:"переключи меня в новый диалог"}});
    fireEvent.submit(screen.getByTestId("thread-composer"));
    await screen.findByText(/Дождитесь ответа помощника/);
    expect(switchConversation).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
    expect(field.value).toContain("новый диалог");
  });
  it("uses the thread composer for Atlas navigation, leaves coworker messages alone",async()=>{
    const {switchConversation}=setupApp({});
    await prompt("Открой тред Релиз Q4");
    const field=await screen.findByTestId("thread-input");
    const client=(globalThis as unknown as {megabrain:MegabrainApi}).megabrain;
    const send=vi.fn();client.sendMessage=send;
    fireEvent.change(field,{target:{value:"@Атлас, покажи где прикрепить файл"}});
    fireEvent.submit(screen.getByTestId("thread-composer"));
    await waitFor(()=>expect(screen.getByTestId("thread-attach").dataset.atlasHighlight).toBe("true"));
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(field,{target:{value:"@user:7 открой новый диалог"}});
    fireEvent.submit(screen.getByTestId("thread-composer"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(switchConversation).not.toHaveBeenCalled();
  });
  it("does not follow suggestions from conversation history without a local click",async()=>{
    const {switchConversation}=setupApp({initialDialog:{...emptyDialog(),items:[{kind:"assistant",id:"m1",text:"Откройте «Диалоги» → «Новый диалог».",final:true}]}});
    const action = await screen.findByTestId("atlas-new-dialog");
    expect(switchConversation).not.toHaveBeenCalled();
    fireEvent.click(action);
    await waitFor(()=>expect(switchConversation).toHaveBeenCalledExactlyOnceWith());
  });
  it("opens a new dialog directly from another personal dialog",async()=>{
    const {switchConversation}=setupApp({});
    await prompt("Ты можешь меня перекинуть в новый диалог отсюда?");
    await waitFor(()=>expect(switchConversation).toHaveBeenCalledExactlyOnceWith());
    expect((await screen.findByTestId("input") as HTMLTextAreaElement).value).toBe("");
  });
  it("offers a separate personal chat before sending, without copying a thread draft",async()=>{
    Element.prototype.scrollIntoView=vi.fn();
    const {switchConversation}=setupApp({});
    await prompt("Открой тред Релиз Q4");
    const input=await screen.findByTestId("thread-input");
    fireEvent.change(input,{target:{value:"@Атлас а мы можем с тобой создать секреный чат?"}});
    const hint=await screen.findByTestId("atlas-private-hint");
    expect(switchConversation).not.toHaveBeenCalled();
    fireEvent.click(hint.querySelector("button")!);
    await waitFor(()=>expect(switchConversation).toHaveBeenCalledWith());
    expect((await screen.findByTestId("input") as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByText(/секреный/)).toBeNull();
    fireEvent.click(screen.getByTestId("atlas-back"));
    expect((await screen.findByTestId("thread-input") as HTMLTextAreaElement).value).toContain("секреный");
  });
  it("shows the context button, never opens it, and Esc clears the highlight",async()=>{
    Element.prototype.scrollIntoView=vi.fn();
    setupApp({});
    await prompt("Покажи, где подключить контекст");
    await waitFor(()=>expect(screen.getByTestId("context-bar-add").dataset.atlasHighlight).toBe("true"));
    fireEvent.keyDown(window,{key:"Escape"});
    expect(screen.getByTestId("context-bar-add").dataset.atlasHighlight).toBeUndefined();
  });
  it("lets the user choose between ambiguous threads and re-checks access before opening",async()=>{
    const {openThread}=setupApp({});
    const client=(globalThis as unknown as {megabrain:MegabrainApi}).megabrain;
    client.listThreads=async spaceId=>({ok:true,value:["a","b"].map(id=>({id,spaceId,title:"Релиз "+id,updatedAt:"2026-12-10",messageCount:0}))});
    await prompt("Открой тред Релиз");
    const choices=await screen.findAllByTestId("atlas-choice");
    expect(choices).toHaveLength(2);
    client.listThreads=async()=>({ok:true,value:[]});
    fireEvent.click(choices[0]!);
    await screen.findByText(/проверьте права/i);
    expect(openThread).not.toHaveBeenCalled();
  });
});
