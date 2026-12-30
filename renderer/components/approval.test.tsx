import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApprovalView } from "../../src/shared/ui";
import { ApprovalScreen } from "./approval";
import { TaskPlanPreview } from "./task-plan";

afterEach(() => {
  cleanup();
  delete (globalThis as { megabrainApproval?: unknown }).megabrainApproval;
});

describe("ApprovalScreen", () => {
  it("keeps Reject and Approve buttons pinned in a shrink-0 footer even with large JSON arguments", async () => {
    const bigContent = Array.from({ length: 120 }, (_, i) => `Строка ${i + 1}: длинное содержимое артефакта для проверки прокрутки`).join(
      "\n",
    );
    const view: ApprovalView = {
      kind: "server",
      requestId: "req-1",
      spaceName: "Платформа и ИТ",
      threadName: "Тест создания треда",
      initiatedBy: "Иван Петров",
      tool: "space.save_artifact@1",
      agent: "harness v9",
      scope: "call",
      runId: "run-1",
      args: JSON.stringify({ name: "megabrain2-resume.md", title: "Резюме", content: bigContent }, null, 2),
    };
    const decide = vi.fn(async () => undefined);
    (globalThis as { megabrainApproval?: unknown }).megabrainApproval = {
      current: async () => view,
      onChange: () => () => undefined,
      decide,
      language: async () => "ru",
    };

    render(<ApprovalScreen />);

    const args = await screen.findByTestId("approval-args");
    expect(args.textContent).toContain("megabrain2-resume.md");
    const actions = screen.getByTestId("approval-actions");
    expect(actions.className).toContain("shrink-0");

    const rejectBtn = screen.getByTestId("approval-reject");
    const approveBtn = screen.getByTestId("approval-approve");
    expect(rejectBtn).toBeTruthy();
    expect(approveBtn).toBeTruthy();

    fireEvent.click(approveBtn);
    await waitFor(() => expect(decide).toHaveBeenCalledWith("approve",view.requestId));
  });
});

it("shows the actual plan and keeps the raw arguments available before confirmation", async () => {
  const request = {
    title: "Сверка цен",
    routing: { ownership: "space", destination: "thread", notifications: "attention_only" },
    trigger: { kind: "event", fallbackMinutes: 15 },
    source: { name: "metrics", object: "D-111" },
    action: { kind: "notify", message: "Цена {value}" },
    formula: "abs(price - quote)",
    filter: { op: "above", value: 5 },
    finish: "first",
    context: "none",
    expiresAt: "2027-01-12T12:00:00Z",
  };
  const view: ApprovalView = {
    kind: "server",
    requestId: "test",
    tool: "create_task",
    scope: "call",
    runId: "run",
    args: JSON.stringify(request),
  };
  (globalThis as { megabrainApproval?: unknown }).megabrainApproval = {
    current: async () => view,
    onChange: () => () => undefined,
    decide: vi.fn(),
  };
  render(<ApprovalScreen />);
  const plan = await screen.findByTestId("task-plan");
  for (const v of ["Пространство", "Текущий тред", "Только ошибки и согласования", "D-111", "abs(price - quote)", "> 5", "0 вызовов", "Без переписки"]) expect(plan.textContent).toContain(v);
  expect(screen.getByTestId("approval-args").textContent).toBe(view.args);
});

it("shows both inputs and the exact reviewer instruction before approval", () => {
  const args = JSON.stringify({
    title: "Order summary",
    trigger: { kind: "interval", everyMinutes: 10 },
    source: { name: "inventory", object: "D-111" },
    action: {
      kind: "analyze",
      instruction: "Draft a summary",
      maxCalls: 4,
      additionalSource: { name: "debt", object: "D-112" },
      review: { executor: { agentId: "auditor", version: 2 }, instruction: "Check the amount" },
    },
    finish: "repeat",
    context: "none",
    expiresAt: "2027-01-12T12:00:00Z",
  });
  render(<TaskPlanPreview args={args} />);
  const preview = screen.getByTestId("task-plan").querySelector("dl");
  for (const value of ["D-111", "D-112", "auditor · v2", "Check the amount", "До 4 вызовов"]) expect(preview?.textContent).toContain(value);
});

it("shows the exact space, roles, recipients and threads in a single approval",async()=>{
 const args=JSON.stringify({stamp:"snapshot",actor:{name:"Дмитрий",userId:"user:1"},space:null,
 members:[{name:"Алиса",userId:"user:2",before:null,after:"editor"}],
 command:{op:"create_space",title:"Бюджет",members:[{userId:"user:2",role:"editor"}],threads:["Финансы"]}});
 const view:ApprovalView={kind:"server",requestId:"workspace",tool:"workspace_apply",scope:"call",runId:"r",args};
 (globalThis as {megabrainApproval?:unknown}).megabrainApproval={current:async()=>view,onChange:()=>()=>undefined,decide:vi.fn()};
 render(<ApprovalScreen/>);
 const plan=await screen.findByTestId("workspace-plan");
 for(const text of ["Дмитрий","Владелец","Бюджет","Алиса","user:2","Редактор","Финансы","во всём пространстве"]) expect(plan.textContent).toContain(text);
 expect(screen.getByTestId("approval-args").textContent).toBe(args);
 expect(screen.getAllByTestId("approval-approve")).toHaveLength(1);
});
