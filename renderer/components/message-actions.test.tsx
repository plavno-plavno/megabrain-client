import MessageActions from "./message-toolbar";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import { MessageScope, ReplyBar, useMessageKeys } from "./message-actions";

const item = {
  kind: "user",
  id: "m1",
  author: { kind: "user", id: "user:1", name: "Alice" },
  status: "sent",
  text: "old",
  revision: 2,
  editedAt: "2026-01-01",
  originConversationId: "c1",
} as const;
function Input() {
  const keys = useMessageKeys();
  return (
    <div className="chat-composer">
      <textarea aria-label="composer" onKeyDownCapture={keys} />
    </div>
  );
}
function mock() {
  const action = vi.fn().mockResolvedValue({ ok: true, value: { history: [{ text: "original", revision: 1 }] } });
  vi.stubGlobal("megabrain", { messageAction: action });
  return action;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("selects a reply, cancels with Escape and hides edit for another member", () => {
  render(
    <MessageScope target={{ spaceId: "s", threadId: "t" }} self="user:2">
      <div className="preview-split">
        <MessageActions item={item} />
        <ReplyBar />
        <Input />
      </div>
    </MessageScope>,
  );
  expect(screen.queryByTitle("Редактировать")).toBeNull();
  fireEvent.click(screen.getByTitle("Ответить"));
  expect(screen.getByText("Alice")).toBeTruthy();
  fireEvent.keyDown(screen.getByLabelText("composer"), { key: "Escape" });
  expect(screen.queryByText("Alice")).toBeNull();
});

it("preserves the source revision and distinguishes corrections from branches", async () => {
  const action = mock();
  render(
    <MessageScope>
      <div className="preview-split">
        <MessageActions item={item} />
        <ReplyBar />
        <Input />
      </div>
    </MessageScope>,
  );
  fireEvent.keyDown(screen.getByLabelText("composer"), { key: "ArrowUp" });
  const editor = screen.getByRole("textbox", { name: "Редактировать" });
  fireEvent.change(editor, { target: { value: "fix" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(screen.queryByText("Сохранить")).toBeNull());
  expect(action).toHaveBeenCalledWith({ originConversationId: "c1", action: { op: "edit", text: "fix", messageId: "m1", revision: 2 } });
  fireEvent.click(screen.getByTitle("Редактировать"));
  fireEvent.click(screen.getByText("Новый ответ в ветке"));
  await waitFor(() => expect(action).toHaveBeenCalledWith({ originConversationId: "c1", action: { op: "fork", text: "old", messageId: "m1", revision: 2 } }));
});

it("keeps the reactions button and the clock together, repeat click removes a reaction", async () => {
  const action = mock();
  const m = { ...item, ts: "2026-12-30T12:00:00Z", reactions: { version: 1, items: [{ actor: "user:1", name: "Alice", emoji: "👍" as const }] } };
  render(
    <MessageScope self="user:1">
      <div data-message-id={m.id}>
        <MessageActions item={m} />
      </div>
    </MessageScope>,
  );
  const bar = screen.getByTestId("message-heading");
  expect(bar.querySelector("time")?.dateTime).toBe(m.ts);
  const button = screen.getByRole("button", { name: "Реакции" });
  expect(button.closest(".message-actions")?.parentElement?.querySelector("time")).toBeTruthy();
  fireEvent.click(button);
  expect(screen.getByText("👍").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByText("👍"));
  await waitFor(() => expect(action).toHaveBeenCalledWith({ originConversationId: "c1", action: { op: "react", messageId: m.id, revision: 2, emoji: null } }));
});
