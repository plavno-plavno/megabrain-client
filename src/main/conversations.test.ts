import { describe, expect, it, vi } from "vitest";
import { MAIN_INVOKE, IpcValidationError, validateInvoke } from "../shared/ipc.js";
import type { UiEvent } from "../shared/ui.js";
import { Conversations, ConversationsError } from "./conversations.js";
import { ClientCore, type ClientCoreOptions } from "./core.js";

const summary = (id: string, title: string) => ({ id, title, updatedAt: "2026-12-09T10:00:00.000Z", messageCount: 2 });

/** Шлюз-заглушка: отвечает на `conversations.*` по типу запроса. */
function harness(reply?: (m: Record<string, unknown>) => unknown) {
  const sent: Record<string, unknown>[] = [];
  const onSwitched = vi.fn();
  const answer =
    reply ??
    ((m) => {
      const requestId = m.requestId;
      if (m.type === "conversations.list")
        return { type: "conversations.listing", requestId, currentId: "c-2", conversations: [summary("c-2", "Курс евро"), summary("c-1", "Остаток")] };
      if (m.type === "conversations.read")
        return { type: "conversations.transcript", requestId, conversationId: m.conversationId, messages: [{ role: "user", id: "0", text: "Курс евро" }] };
      if (m.type === "conversations.switch") return { type: "conversations.switched", requestId, conversationId: m.conversationId ?? "c-new", messages: [] };
      return undefined;
    });
  const c: Conversations = new Conversations({
    send: (m) => {
      sent.push(m);
      const r = answer(m);
      if (r) queueMicrotask(() => c.onRaw(r));
      return true;
    },
    onSwitched,
    timeoutMs: 1000,
  });
  return { c, sent, onSwitched };
}

describe("conversation: Прежние диалоги — запросы к шлюзу", () => {
  it("conversation: Пользователь начинает новый диалог и Пользователь возвращается к прежнему диалогу — список, текст и переключение по requestId", async () => {
    const { c, sent } = harness();
    expect(await c.list()).toEqual({ currentId: "c-2", conversations: [summary("c-2", "Курс евро"), summary("c-1", "Остаток")] });
    expect(await c.current()).toEqual({ conversationId: "c-2", messages: [{ role: "user", id: "0", text: "Курс евро" }] });
    expect(await c.switchTo("c-1")).toEqual({ conversationId: "c-1", messages: [] });
    expect(await c.switchTo()).toEqual({ conversationId: "c-new", messages: [] });
    expect(sent.map((m) => m.type)).toEqual(["conversations.list", "conversations.list", "conversations.read", "conversations.switch", "conversations.switch"]);
    expect(sent.at(-1)).not.toHaveProperty("conversationId");
  });

  it("conversation: Переключение во время ответа — отказ conflict доходит до интерфейса с кодом", async () => {
    const { c } = harness((m) => {
      queueMicrotask(() => c.onError({ code: "conflict", message: "the assistant is busy", ref: m.requestId as string }));
      return undefined;
    });
    await expect(c.switchTo()).rejects.toMatchObject({ code: "conflict" });
  });

  it("conversation: Диалог сменили на другом устройстве — событие conversation.switched показывает текущий диалог; без связи — offline", async () => {
    const { c, onSwitched } = harness();
    expect(c.onRaw({ type: "conversation.switched", cursor: "1-0", conversationId: "c-1" })).toBe(true);
    expect(onSwitched).toHaveBeenCalledTimes(1);
    expect(c.onRaw({ type: "assistant.message", cursor: "2-0", responseId: "r", text: "x" })).toBe(false);
    const offline = new Conversations({ send: () => false, onSwitched: () => undefined });
    await expect(offline.list()).rejects.toBeInstanceOf(ConversationsError);
    await expect(offline.list()).rejects.toMatchObject({ code: "offline" });
  });

  it("ipc: conversations.switch принимает только идентификатор диалога", () => {
    expect(validateInvoke(MAIN_INVOKE, "conversations.switch", [{}])).toEqual([{}]);
    expect(validateInvoke(MAIN_INVOKE, "conversations.switch", [{ conversationId: "c-1" }])).toEqual([{ conversationId: "c-1" }]);
    expect(() => validateInvoke(MAIN_INVOKE, "conversations.switch", [{ conversationId: "c-1", path: "/etc" }])).toThrow(IpcValidationError);
    expect(MAIN_INVOKE["conversations.list"]).toBeDefined();
  });
});

describe("conversation: Прежние диалоги — лента", () => {
  it("showConversation заменяет реплики ленты текстом диалога, ожидающее согласование и задачи остаются", () => {
    const events: UiEvent[] = [];
    const platform = { notify: () => {}, isFocused: () => true, emit: (e: UiEvent) => events.push(e), showApproval: vi.fn(), closeApproval: vi.fn() };
    const core = new ClientCore({ platform } as unknown as ClientCoreOptions);
    const internal = core as unknown as { apply(e: unknown): void };
    internal.apply({ type: "assistant.message", cursor: "1-0", responseId: "old", text: "старый ответ" });
    internal.apply({ type: "approval.request", cursor: "2-0", requestId: "q1", tool: "erp.order", args: {}, runId: "h", scope: "call" });
    internal.apply({ type: "task.update", cursor: "3-0", taskId: "t1", kind: "agent_run", title: "Отчёт", status: "running" });

    core.showConversation([
      { role: "user", id: "0", text: "Остаток М8?" },
      { role: "assistant", id: "1", text: "120 шт." },
    ]);

    const d = core.dialogState;
    expect(d.items.filter((i) => i.kind === "user" || i.kind === "assistant").map((i) => (i as { text: string }).text)).toEqual(["Остаток М8?", "120 шт."]);
    expect(d.approvals.q1?.outcome).toBeUndefined();
    expect(d.tasks.t1?.status).toBe("running");
    expect(platform.closeApproval).not.toHaveBeenCalled();
    expect(events.at(-1)).toEqual({ kind: "conversations" });
  });
});
