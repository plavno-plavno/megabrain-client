import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyDialog } from "../../src/shared/dialog";
import type { ConversationSummary, MegabrainApi, UiSnapshot } from "@/lib/api";
import { App } from "./app";
import { ConversationsNav } from "./conversations";

const baseSnapshot = (): UiSnapshot => ({
  status: {
    session: { state: "signed_in", email: "user@example.com", ephemeral: false },
    connection: "online",
    policy: { allowRoots: true },
  },
  dialog: emptyDialog(),
  dialogs: { personal: emptyDialog() },
  roots: [],
  filesEnabled: true,
});

describe("Стабильность списка диалогов и левого меню", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("сортирует диалоги по updatedAt и не меняет порядок при переключении на другой диалог", async () => {
    const entries: ConversationSummary[] = [
      { id: "c1", title: "Самый старый", updatedAt: "2026-12-08T10:00:00Z", messageCount: 2 },
      { id: "c3", title: "Самый свежий", updatedAt: "2026-12-10T10:00:00Z", messageCount: 4 },
      { id: "c2", title: "Средний", updatedAt: "2026-12-09T10:00:00Z", messageCount: 3 },
    ];
    let currentId = "c3";
    const switchConversation = vi.fn(async (id?: string) => {
      if (id) currentId = id;
      return { ok: true as const, value: { conversationId: currentId } };
    });

    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      onEvent: () => () => undefined,
      // Server returns [current, ...archive], moving the active conversation to the front of the array.
      listConversations: async () => ({
        ok: true,
        value: {
          currentId,
          conversations: [
            entries.find((c) => c.id === currentId)!,
            ...entries.filter((c) => c.id !== currentId),
          ],
        },
      }),
      switchConversation,
    };

    render(<ConversationsNav online onOpen={vi.fn()} />);

    const initialButtons = await screen.findAllByTestId("conversation");
    expect(initialButtons.map((b) => b.getAttribute("title"))).toEqual(["Самый свежий", "Средний", "Самый старый"]);
    expect(initialButtons[0]?.getAttribute("data-current")).toBe("true");

    fireEvent.click(initialButtons[2]!);
    await waitFor(() => expect(switchConversation).toHaveBeenCalledWith("c1"));
    await waitFor(() => {
      const updated = screen.getAllByTestId("conversation");
      expect(updated[2]?.getAttribute("data-current")).toBe("true");
    });

    const afterButtons = screen.getAllByTestId("conversation");
    expect(afterButtons.map((b) => b.getAttribute("title"))).toEqual(["Самый свежий", "Средний", "Самый старый"]);
    expect(afterButtons[0]?.getAttribute("data-current")).toBeNull();
    expect(afterButtons[2]?.getAttribute("data-current")).toBe("true");
  });

  it("левое меню не использует скользящий индикатор и анимацию букв при клике", async () => {
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      getState: async () => baseSnapshot(),
      onEvent: () => () => undefined,
      listConversations: async () => ({
        ok: true,
        value: { currentId: "c1", conversations: [{ id: "c1", title: "Личный чат", updatedAt: "2026-12-10T10:00:00Z", messageCount: 0 }] },
      }),
      listSpaces: async () => ({ ok: true, value: [] }),
      listSpace: async () => ({ ok: true, value: [] }),
      getLanguage: async () => ({ language: "ru", languages: ["ru", "en"], rtl: false }),
      getNotificationSettings: async () => ({
        ok: true,
        value: { email: "user@example.com", phone: "+48500100200", channel: "email", whatsappAvailable: true, mailbox: null, mailProviders: [] },
      }),
    };

    const { container } = render(<App />);
    const navDialog = await screen.findByTestId("nav-dialog");
    const navFiles = screen.getByTestId("nav-files");

    expect(container.querySelector(".nav-indicator")).toBeNull();
    expect(container.querySelector("nav .roll-char")).toBeNull();
    expect(navDialog.className).toContain("bg-accent");
    expect(navFiles.className).not.toContain("bg-accent text-white");

    const conversation = await screen.findByTestId("conversation");
    expect(conversation.getAttribute("aria-current")).toBe("true");
    fireEvent.click(navFiles);
    expect(conversation.getAttribute("aria-current")).toBeNull();
    expect(conversation.getAttribute("data-current")).toBe("true");
    expect(navFiles.getAttribute("aria-current")).toBe("page");
    expect(navFiles.className).toContain("bg-accent");
    expect(container.querySelector(".nav-indicator")).toBeNull();
    expect(container.querySelector("nav .roll-char")).toBeNull();
  });
});
