import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyDialog } from "../../src/shared/dialog";
import type { MegabrainApi, SpaceSummary, UiSnapshot } from "@/lib/api";
import { FilePreviewPane } from "./markdown-preview";
import { PagePreviewOcclusionProvider } from "./page-preview-occlusion";
import { App } from "./app";
import { SpacesNav } from "./spaces-nav";

const baseSnapshot = (canCreateSpace?: boolean): UiSnapshot => ({
  status: {
    session: { state: "signed_in", email: "user@example.com", ephemeral: false },
    connection: "online",
    policy: { allowRoots: true, ...(canCreateSpace !== undefined ? { canCreateSpace } : {}) },
  },
  dialog: emptyDialog(),
  dialogs: { personal: emptyDialog() },
  roots: [],
  filesEnabled: true,
});

describe("SpacesNav и боковая панель пространств", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("collaborative-spaces-ui: Личная секция остаётся доступной при добавлении пространств", async () => {
    const spaces: SpaceSummary[] = [
      { id: "spc_1", title: "Команда продаж", description: "", status: "active", role: "editor", unreadCount: 2, activeRunsCount: 1 },
    ];
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getState: async () => baseSnapshot(true),
      onEvent: () => () => undefined,
      listConversations: async () => ({
        ok: true,
        value: { currentId: "c1", conversations: [{ id: "c1", title: "Личный чат", updatedAt: "2026-12-10T10:00:00Z", messageCount: 0 }] },
      }),
      listSpaces: async () => ({ ok: true, value: spaces }),
      getLanguage: async () => ({ language: "ru", languages: ["ru", "en"], rtl: false }),
      getNotificationSettings: async () => ({
        ok: true,
        value: { email: "user@example.com", phone: "+48500100200", channel: "email", whatsappAvailable: true, mailbox: null, mailProviders: [] },
      }),
    };

    render(<App />);
    await screen.findByTestId("spaces-nav");

    expect(screen.getByTestId("nav-dialog")).toBeTruthy();
    expect(screen.getByTestId("nav-files")).toBeTruthy();
    expect(screen.getByTestId("nav-folders")).toBeTruthy();
    expect(screen.getByTestId("nav-log")).toBeTruthy();
    expect(screen.queryByTestId("nav-settings")).toBeNull();
    expect(await screen.findByTestId("space-nav-item")).toBeTruthy();
    expect(screen.getByTestId("space-badge").textContent).toBe("2");
  });

  it("collaborative-spaces-ui: Отображение списка пространств и переключение между ними", async () => {
    const onSelect = vi.fn();
    const spaces: SpaceSummary[] = [
      { id: "spc_1", title: "Продажи", description: "", status: "active", role: "owner", unreadCount: 1, activeRunsCount: 1 },
      { id: "spc_2", title: "Разработка", description: "", status: "active", role: "editor", unreadCount: 0, activeRunsCount: 2 },
    ];
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpaces: async () => ({ ok: true, value: spaces }),
    };

    render(<SpacesNav online activeSpaceId="spc_1" canCreate onSelect={onSelect} />);
    const items = await screen.findAllByTestId("space-nav-item");
    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute("aria-current")).toBe("page");
    expect(screen.getAllByTestId("space-badge")).toHaveLength(1);
    expect(screen.getByTestId("space-badge").textContent).toBe("1");

    fireEvent.click(items[1]!);
    expect(onSelect).toHaveBeenCalledWith("spc_2");
  });

  it("collaborative-spaces-ui: Создание нового пространства через модальное окно", async () => {
    const onSelect = vi.fn();
    const createSpace = vi.fn(async (req: { title: string; description?: string }) => ({
      ok: true as const,
      value: {
        id: "spc_new",
        title: req.title,
        description: req.description ?? "",
        status: "active" as const,
        role: "owner" as const,
        members: [],
        agents: [],
        connections: [],
      },
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpaces: async () => ({ ok: true, value: [] }),
      createSpace,
    };

    render(<SpacesNav online activeSpaceId={null} canCreate onSelect={onSelect} />);
    await screen.findByTestId("spaces-empty");

    fireEvent.click(screen.getByTestId("space-create-btn"));
    expect(screen.getByTestId("create-space-modal")).toBeTruthy();

    fireEvent.change(screen.getByTestId("create-space-title"), { target: { value: "Маркетинг" } });
    fireEvent.change(screen.getByTestId("create-space-description"), { target: { value: "Кампании Q4" } });
    fireEvent.click(screen.getByTestId("create-space-submit"));

    await waitFor(() => expect(createSpace).toHaveBeenCalledWith({ title: "Маркетинг", description: "Кампании Q4" }));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith("spc_new"));
    expect(screen.queryByTestId("create-space-modal")).toBeNull();
    expect(screen.getByTestId("space-nav-item").textContent).toContain("Маркетинг");
  });

  it("collaborative-spaces-ui: Отсутствие права создания пространства", async () => {
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpaces: async () => ({ ok: true, value: [] }),
    };

    render(<SpacesNav online activeSpaceId={null} canCreate={false} onSelect={vi.fn()} />);
    await screen.findByTestId("spaces-empty");

    const btn = screen.getByTestId("space-create-btn") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(screen.getByTestId("space-create-hint")).toBeTruthy();
    fireEvent.click(btn);
    expect(screen.queryByTestId("create-space-modal")).toBeNull();
  });

  it("открытие create-space-modal скрывает активный WebContentsView предпросмотра через PagePreviewOcclusionContext", async () => {
    const setPagePreviewVisible = vi.fn(async () => true);
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpaces: async () => ({ ok: true, value: [] }),
      openPagePreview: vi.fn(async () => ({
        ok: true as const,
        value: { previewId: "p-abcdef0123456789", electronVersion: "45.7.0", sha256: "d".repeat(64), bytes: 512 },
      })),
      setPagePreviewBounds: vi.fn(async () => true),
      setPagePreviewVisible,
      closePagePreview: vi.fn(async () => true),
      onEvent: () => () => undefined,
    };

    render(
      <PagePreviewOcclusionProvider>
        <SpacesNav online activeSpaceId={null} canCreate onSelect={vi.fn()} />
        <FilePreviewPane path="docs/draft.html" onClose={vi.fn()} />
      </PagePreviewOcclusionProvider>,
    );

    await waitFor(() =>
      expect(setPagePreviewVisible).toHaveBeenLastCalledWith({ previewId: "p-abcdef0123456789", visible: true }),
    );

    fireEvent.click(screen.getByTestId("space-create-btn"));
    expect(screen.getByTestId("create-space-modal")).toBeTruthy();
    await waitFor(() =>
      expect(setPagePreviewVisible).toHaveBeenLastCalledWith({ previewId: "p-abcdef0123456789", visible: false }),
    );

    fireEvent.click(screen.getByTestId("create-space-cancel"));
    await waitFor(() =>
      expect(setPagePreviewVisible).toHaveBeenLastCalledWith({ previewId: "p-abcdef0123456789", visible: true }),
    );
  });
});

it("показывает приглашение при возврате в окно без перезапуска", async () => {
  const listSpaces = vi.fn().mockResolvedValueOnce({ok:true,value:[]}).mockResolvedValue({ok:true,value:[
    {id:"team",title:"Операционная группа",description:"",status:"active",role:"editor",unreadCount:2,activeRunsCount:0}
  ]});
  (globalThis as {megabrain?: Partial<MegabrainApi>}).megabrain={listSpaces};
  try {
    render(<SpacesNav online activeSpaceId={null} canCreate={false} onSelect={vi.fn()} />);
    await waitFor(()=>expect(listSpaces).toHaveBeenCalledOnce());
    fireEvent.focus(window);
    expect(await screen.findByText("Операционная группа")).toBeTruthy();
  } finally {
    cleanup();
    delete (globalThis as {megabrain?: Partial<MegabrainApi>}).megabrain;
  }
});
