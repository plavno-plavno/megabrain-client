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

  it("collaborative-spaces-ui: Получение реплики коллеги с атрибуцией user", () => {
    const msgEvent: DialogEvent = {
      type: "thread.message",
      cursor: "c10",
      messageId: "m-col-1",
      spaceId: "spc_1",
      threadId: "thr_1",
      author: { kind: "user", id: "user:dmitri", name: "Dmitri", role: "editor" },
      text: "Загрузил бриф Ромашки",
      attachments: ["inbox/romashka.pdf"],
    };
    let s = run([msgEvent]);
    expect(s.items[0]).toEqual({
      kind: "user",
      id: "m-col-1",
      text: "Загрузил бриф Ромашки",
      status: "sent",
      attachments: ["inbox/romashka.pdf"],
      author: { kind: "user", id: "user:dmitri", name: "Dmitri", role: "editor" },
    });

    s = run([
      {
        type: "stream.snapshot",
        cursor: "c20",
        messages: [
          {
            role: "user",
            id: "m-snap-1",
            text: "Из снимка",
            author: { kind: "user", id: "user:elena", name: "Elena" },
          } as unknown as import("@megabrain/contracts").StreamSnapshot["messages"][number],
        ],
        pendingApprovals: [],
        tasks: [],
      },
    ]);
    expect(s.items[0]).toMatchObject({ kind: "user", id: "m-snap-1", author: { kind: "user", id: "user:elena", name: "Elena" } });
  });

  it("collaborative-spaces-ui: Получение ответа агента с версией из события потока", () => {
    const agentAuthor = { kind: "agent" as const, id: "sales-report", name: "Аналитик продаж", agentVersion: 4 };
    const s = run([
      { type: "assistant.delta", cursor: "c1", responseId: "resp-1", text: "Готовлю ", author: agentAuthor } as unknown as DialogEvent,
      { type: "assistant.delta", cursor: "c2", responseId: "resp-1", text: "сводку" },
      { type: "assistant.message", cursor: "c3", responseId: "resp-1", text: "Готовлю сводку", author: agentAuthor } as unknown as DialogEvent,
    ]);
    expect(s.items[0]).toMatchObject({
      kind: "assistant",
      id: "resp-1",
      text: "Готовлю сводку",
      final: true,
      author: agentAuthor,
    });
  });

  it("объединяет потоковый assistant.delta и финальный assistant.message одного runId без дубля", () => {
    const agentAuthor = { kind: "agent" as const, id: "harness", name: "Оркестратор", agentVersion: 8 };
    const s = run([
      { type: "assistant.delta", cursor: "c1", responseId: "run/acme/1#1.0", runId: "run/acme/1", text: "Кратко по треду", author: agentAuthor } as unknown as DialogEvent,
      { type: "assistant.message", cursor: "c2", responseId: "thread/acme/spc_1/thr_1#task:run/acme/1", runId: "run/acme/1", text: "Кратко по треду: готово.", author: agentAuthor } as unknown as DialogEvent,
    ]);
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({
      kind: "assistant",
      text: "Кратко по треду: готово.",
      final: true,
      runId: "run/acme/1",
      author: agentAuthor,
    });
  });

  it("обновляет 6-шаговый page.progress, сбрасывает цикл на новой итерации и сворачивает при done + tool.finished", () => {
    let s = run([
      {
        type: "page.progress",
        cursor: "p1",
        runId: "run_page_1",
        parentRunId: "run_parent_1",
        phase: "analyze",
        iteration: 1,
        maxIterations: 3,
        message: "Анализирую структуру данных",
      },
      {
        type: "page.progress",
        cursor: "p2",
        runId: "run_page_1",
        parentRunId: "run_parent_1",
        phase: "check",
        iteration: 1,
        maxIterations: 3,
        checks: { errors: 2, warnings: 1 },
        thumbnail: { path: "artifacts/page-builder/run_page_1/thumb.png" },
      },
    ]);
    expect(s.items).toHaveLength(1);
    expect(s.items[0]).toMatchObject({
      kind: "page_progress",
      id: "run_page_1",
      phase: "check",
      completedSteps: ["analyze", "plan", "generate", "behavior"],
      iteration: 1,
      maxIterations: 3,
      checks: { errors: 2, warnings: 1 },
      thumbnail: "artifacts/page-builder/run_page_1/thumb.png",
    });

    // Iteration 2 resets generate..visual while keeping analyze & plan completed.
    s = run(
      [
        {
          type: "page.progress",
          cursor: "p3",
          runId: "run_page_1",
          parentRunId: "run_parent_1",
          phase: "generate",
          iteration: 2,
          maxIterations: 3,
          message: "Исправляем переполнение",
        },
      ],
      s,
    );
    expect(s.items[0]).toMatchObject({
      kind: "page_progress",
      phase: "generate",
      completedSteps: ["analyze", "plan"],
      iteration: 2,
      message: "Исправляем переполнение",
    });

    // Completion + artifact collapses progress card.
    s = run(
      [
        {
          type: "page.progress",
          cursor: "p4",
          runId: "run_page_1",
          parentRunId: "run_parent_1",
          phase: "done",
          iteration: 2,
          maxIterations: 3,
          review: { overall: 4.5, pass: true },
        },
        {
          type: "tool.finished",
          cursor: "p5",
          toolCallId: "tc_page",
          tool: "page.create@1",
          outcome: "ok",
          runId: "run_parent_1",
          artifact: {
            path: "artifacts/page-builder/run_page_1/deck.html",
            title: "Презентация",
            mediaType: "text/html",
            page: { sha256: "a".repeat(64), status: "passed", electron: "45.7.0", kind: "presentation" },
          },
        } as unknown as DialogEvent,
      ],
      s,
    );
    expect(s.items[0]).toMatchObject({
      kind: "page_progress",
      phase: "done",
      completedSteps: ["analyze", "plan", "generate", "behavior", "check", "visual"],
      collapsed: true,
    });
    expect(s.items[1]).toMatchObject({
      kind: "tool",
      artifact: { path: "artifacts/page-builder/run_page_1/deck.html", page: { status: "passed", kind: "presentation" } },
    });

    // Failed state stays expanded (collapsed === false).
    const failed = run([
      {
        type: "page.progress",
        cursor: "f1",
        runId: "run_fail",
        parentRunId: "run_p2",
        phase: "failed",
        iteration: 1,
        maxIterations: 3,
        message: "Превышен лимит времени сборки",
      },
    ]);
    expect(failed.items[0]).toMatchObject({
      kind: "page_progress",
      phase: "failed",
      collapsed: false,
      message: "Превышен лимит времени сборки",
    });
  });
});
