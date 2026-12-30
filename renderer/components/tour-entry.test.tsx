import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { emptyDialog } from "../../src/shared/dialog";
import type { MegabrainApi, UiEvent, UiSnapshot } from "@/lib/api";
import { App } from "./app";

vi.mock("./space-workspace", () => ({
  SpaceWorkspace: ({ spaceId }: { spaceId: string }) => <div data-testid="opened-space">{spaceId}</div>,
}));

function openWorkspace(hasHistory = false) {
  const listeners = new Set<(e: UiEvent) => void>();
  const snapshot: UiSnapshot = {
    status: {
      session: { tenant: "one", userId: "user:42", state: "signed_in", ephemeral: false },
      connection: "online",
      policy: { allowRoots: true },
    },
    dialog: emptyDialog(), roots: [], filesEnabled: true,
  };
  const api: Partial<MegabrainApi> = {
    getState: async () => snapshot,
    getNotificationSettings: async () => ({
      ok: true,
      value: { email: null, phone: null, channel: "email", whatsappAvailable: false, mailbox: null, mailProviders: [] },
    }),
    onEvent: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    listSpaces: async () => ({ ok: true, value: [] }),
    listConversations: async () => ({
      ok: true,
      value: { currentId: "new", conversations: hasHistory
        ? [{ id: "old", title: "Earlier chat", updatedAt: "2026-12-01T12:00:00Z", messageCount: 2 }] : [] },
    }),
  };
  vi.stubGlobal("megabrain", api);
  const app = render(<App />);
  return { ...app, emit: (e: UiEvent) => act(() => listeners.forEach((fn) => fn(e))) };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("Meridian guide entry", () => {
  it("keeps an existing account's empty chat and still offers a manual launch in compact mode", async () => {
    localStorage.setItem("megabrain.compactSidebar", "1");
    openWorkspace(true);
    await screen.findByText("Earlier chat");
    expect(screen.queryByTestId("tour-invite")).toBeNull();
    expect(screen.getByTestId("sidebar").dataset.compact).toBe("true");
    fireEvent.click(screen.getByTestId("tour-nav"));
    expect(await screen.findByTestId("orbit-tour")).toBeTruthy();
  });

  it.each(["Позже", "Пропустить обучение"])("respects %s across sessions and leaves the chat ready", async (label) => {
    const app = openWorkspace();
    fireEvent.click(await screen.findByText(label));
    expect(screen.queryByTestId("tour-invite")).toBeNull();
    expect(screen.getByTestId("input")).toBeTruthy();
    app.unmount();
    openWorkspace();
    await screen.findByTestId("tour-nav");
    expect(screen.queryByTestId("tour-invite")).toBeNull();
  });

  it("pauses a lesson for incoming navigation and can return to the same thread", async () => {
    const app = openWorkspace();
    fireEvent.click(await screen.findByTestId("tour-start"));
    await screen.findByTestId("orbit-tour");
    fireEvent.click(screen.getByText("Подготовь приглашение на показ «Орбиты»"));
    app.emit({ kind: "navigate", spaceId: "work", threadId: "launch" });
    expect((await screen.findByTestId("opened-space")).textContent).toBe("work");
    expect(screen.queryByTestId("orbit-tour")).toBeNull();
    fireEvent.click(screen.getByTestId("tour-nav"));
    expect((await screen.findByTestId("orbit-tour")).dataset.scene).toBe("composer");
    fireEvent.click(screen.getByTestId("tour-exit"));
    await waitFor(() => expect(screen.getByTestId("opened-space").textContent).toBe("work"));
  });
});
