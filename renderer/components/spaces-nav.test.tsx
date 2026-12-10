import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyDialog } from "../../src/shared/dialog";
import type { MegabrainApi, SpaceSummary, UiSnapshot } from "@/lib/api";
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
    expect(screen.getByTestId("nav-settings")).toBeTruthy();
    expect(await screen.findByTestId("space-nav-item")).toBeTruthy();
    expect(screen.getByTestId("space-badge").textContent).toBe("3");
  });

  it("collaborative-spaces-ui: Отображение списка пространств и переключение между ними", async () => {
    const onSelect = vi.fn();
    const spaces: SpaceSummary[] = [
      { id: "spc_1", title: "Продажи", description: "", status: "active", role: "owner", unreadCount: 1, activeRunsCount: 1 },
      { id: "spc_2", title: "Разработка", description: "", status: "active", role: "editor", unreadCount: 0, activeRunsCount: 0 },
    ];
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpaces: async () => ({ ok: true, value: spaces }),
    };

    render(<SpacesNav online activeSpaceId="spc_1" canCreate onSelect={onSelect} />);
    const items = await screen.findAllByTestId("space-nav-item");
    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("space-badge").textContent).toBe("2");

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
});
