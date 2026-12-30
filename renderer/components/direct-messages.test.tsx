import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DirectCommand, DirectContact } from "../../src/shared/direct";
import { DirectChat } from "./direct-chat";
import { DirectNav, useDirect } from "./direct-messages";

const globalClient = globalThis as { megabrain?: unknown };
const peer: DirectContact = {
  id: "user:2",
  name: "Ирина",
  email: "test@example.test",
  department: "Продажи",
  avatar: null,
  at: null,
  seq: 0,
  seen: 0,
  peerSeen: 0,
  first: null,
  latest: null,
  unread: 0,
  received: null,
};
const ok = (value: unknown) => ({ ok: true, value });
afterEach(() => {
  cleanup();
  delete globalClient.megabrain;
  vi.restoreAllMocks();
});

it("discards a previous session's late directory and isolates drafts", async () => {
  let finish!: (result: unknown) => void;
  globalClient.megabrain = {
    direct: vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(ok({ org: 2, peers: [] })),
  };
  const hook = renderHook((account: string) => useDirect(account, true), { initialProps: "one" });
  hook.result.current.drafts.set(peer.id, { text: "private" });
  hook.rerender("two");
  await waitFor(() => expect(hook.result.current.org).toBe(2));
  await act(async () => finish(ok({ org: 1, peers: [peer] })));
  expect(hook.result.current.peers).toHaveLength(0);
  expect(hook.result.current.drafts.get(peer.id).text).toBe("");
});
it("finds a colleague by department and keeps the send key on retry", async () => {
  const calls: DirectCommand[] = [];
  globalClient.megabrain = {
    direct: async (c: DirectCommand) => {
      if (c.op === "list") return ok({ org: 1, peers: [peer] });
      if (c.op === "history") return ok({ messages: [], more: false });
      calls.push(c);
      return calls.length === 1 ? { ok: false, error: { code: "unavailable" } } : ok({ seq: 1 });
    },
  };
  function Probe() {
    const direct = useDirect("demo", true);
    if (!direct.org) return null;
    return (
      <>
        <DirectNav direct={direct} open={() => {}} compact={false} expand={() => {}} />
        <DirectChat peer={peer} direct={direct} back={() => {}} />
      </>
    );
  }
  render(<Probe />);
  fireEvent.click(await screen.findByRole("button", { name: "Найти коллегу" }));
  const search = screen.getByPlaceholderText("Имя, почта или отдел");
  fireEvent.change(search, { target: { value: "чужой" } });
  expect(screen.queryByTestId("direct-contact")).toBeNull();
  fireEvent.change(search, { target: { value: "продажи" } });
  expect(screen.getByTestId("direct-contact").textContent).toContain("Ирина");
  const box = screen.getByLabelText("Личное сообщение") as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: "hi" } });
  fireEvent.click(screen.getByLabelText("Отправить"));
  await screen.findByRole("alert");
  expect(box.value).toBe("hi");
  fireEvent.click(screen.getByLabelText("Повторить"));
  await waitFor(() => expect(box.value).toBe(""));
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]);
});
