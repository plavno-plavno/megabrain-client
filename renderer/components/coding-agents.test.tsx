import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CodingPanel } from "./coding-agents";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const project = { id: "project", owner: "dev", name: "Dev", label: "Product", provider: "codex", local: true };
const task = {
  id: "t",
  state: "review",
  author: "author",
  owner: "dev",
  sender: "Sender",
  recipient: "Dev",
  label: "Product",
  project: "project",
  revision: 3,
  brief: "Fix it",
  discussion: [],
};
it("requires an explicit target and sends only the reviewed brief", async () => {
  const send = vi.fn(async (c: {action:string}) => (c.action === "list" ? { projects: [project], tasks: [] } : true));
  vi.stubGlobal("megabrain", { connectors: send, capabilities: { localFiles: false } });
  render(<CodingPanel space="room" thread="one" mine="author" input="Fix it" trigger={1} clear={() => {}} />);
  const select = await screen.findByRole("combobox");
  expect(send.mock.calls.every(([c]) => c.action === "list")).toBe(true);
  fireEvent.change(select, { target: { value: "project" } });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "fix UI" } });
  fireEvent.click(screen.getByText("Отправить"));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      { op: "coding", action: "create", project: "project", thread: "one", brief: "fix UI", request: expect.any(String) },
      "room",
    ),
  );
});
it("does not send the private draft back to the server", async () => {
  const send = vi.fn(async (c: {action:string}) =>
    c.action === "list" ? { projects: [project], tasks: [task] } : c.action === "draft" ? "private" : true,
  );
  vi.stubGlobal("megabrain", { connectors: send });
  render(<CodingPanel space="room" thread="one" mine="dev" input="" trigger={1} clear={() => {}} />);
  fireEvent.click(await screen.findByText("Проверить результат"));
  const edit = await screen.findByDisplayValue("private");
  expect(send.mock.calls.some(([c]) => c.action === "publish")).toBe(false);
  fireEvent.change(edit, { target: { value: "checked" } });
  fireEvent.click(screen.getByText("Опубликовать"));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(
      { op: "coding", action: "publish", id: "t", revision: 3, thread: "one", text: "checked" },
      "room",
    ),
  );
  expect(JSON.stringify(send.mock.calls)).not.toContain("private");
});
