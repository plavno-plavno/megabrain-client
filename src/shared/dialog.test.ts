import { describe, expect, it } from "vitest";
import { applyDialogEvent, emptyDialog, pendingApprovals, type DialogEvent, type DialogState } from "./dialog.js";

const run = (events: DialogEvent[], s: DialogState = emptyDialog()) => events.reduce(applyDialogEvent, s);
const textOf = (s: DialogState, id: string) => (s.items.find((x) => x.kind === "assistant" && x.id === id) as { text: string } | undefined)?.text;

describe("модель диалога", () => {
  it("conversation: Ответ приходит частями — текст дополняется по мере assistant.delta", () => {
    const s = run([
      { type: "assistant.delta", cursor: "c1", responseId: "r1", text: "Оста" },
      { type: "assistant.delta", cursor: "c2", responseId: "r1", text: "ток: 5" },
    ]);
    expect(textOf(s, "r1")).toBe("Остаток: 5");
  });

  it("conversation: Сервер сбросил частичный ответ — накопленный текст убран, фрагменты выводятся заново", () => {
    const s = run([
      { type: "assistant.delta", cursor: "c1", responseId: "r1", text: "Ошибочн" },
      { type: "assistant.reset", cursor: "c2", responseId: "r1" },
      { type: "assistant.delta", cursor: "c3", responseId: "r1", text: "Верно" },
    ]);
    expect(textOf(s, "r1")).toBe("Верно");
  });

  it("conversation: Ответ завершён — остаётся содержимое assistant.message как окончательный ответ", () => {
    const s = run([
      { type: "assistant.delta", cursor: "c1", responseId: "r1", text: "Оста" },
      { type: "assistant.message", cursor: "c2", responseId: "r1", text: "Остаток: 5 шт." },
      { type: "assistant.delta", cursor: "c3", responseId: "r1", text: "мусор" },
    ]);
    expect(textOf(s, "r1")).toBe("Остаток: 5 шт.");
    expect(s.items.filter((x) => x.kind === "assistant")).toHaveLength(1);
  });

  it("согласование: запрос ожидает до approval.resolved", () => {
    const req: DialogEvent = { type: "approval.request", cursor: "c1", requestId: "q1", tool: "fs.upload", args: { path: "/a.pdf" }, runId: "harness/acme/user:42", scope: "call" };
    let s = run([req]);
    expect(pendingApprovals(s).map((a) => a.requestId)).toEqual(["q1"]);
    s = run([{ type: "approval.resolved", cursor: "c2", requestId: "q1", outcome: "approved" }], s);
    expect(pendingApprovals(s)).toEqual([]);
    expect(s.approvals.q1?.outcome).toBe("approved");
  });

  it("снимок заменяет ленту, согласования и задачи", () => {
    const before = run([{ type: "assistant.message", cursor: "c1", responseId: "old", text: "старое" }]);
    const s = run(
      [
        {
          type: "stream.snapshot",
          cursor: "c9",
          messages: [
            { role: "user", id: "u1", text: "вопрос" },
            { role: "assistant", id: "a1", text: "ответ" },
          ],
          pendingApprovals: [{ requestId: "q2", tool: "mcp_erp_po_create", args: {}, runId: "run/acme/x", scope: "call" }],
          tasks: [{ taskId: "run/acme/x", kind: "agent_run", title: "Заказ", status: "waiting_approval" }],
        },
      ],
      before,
    );
    expect(s.items.map((x) => `${x.kind}:${x.id}`)).toEqual(["user:u1", "assistant:a1", "approval:q2", "task:run/acme/x"]);
    expect(textOf(s, "old")).toBeUndefined();
    expect(s.tasks["run/acme/x"]?.status).toBe("waiting_approval");
  });
});
