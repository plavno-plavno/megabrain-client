import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecurringTasks } from "./recurring-tasks";
import { checksFor, estimates, nextCheck, HOUR } from "./job-monitor";
import type { RecurringTask } from "../../src/shared/recurring";
const sample: RecurringTask = {
  id: "task/acme/abc",
  title: "Отгрузка 48291",
  context: "none",
  agentId: "harness",
  status: "waiting_approval",
  revision: 7,
  trigger: { kind: "event", fallbackMinutes: 15 },
  mode: "code",
  action: "transfer",
  source: { name: "orders", object: "48291" },
  approval: { destination: "sap", value: "TR-101" },
  checks: 25,
  calls: 0,
  maxCalls: 0,
  tokens: 0,
  matches: 0,
  skipped: 24,
  history: [],
  expiresAt: "2027-01-10T00:00:00Z",
  stale: false,
};
function mount(row: RecurringTask) {
  const controlRecurring = vi.fn().mockResolvedValue({ ok: true, value: { ok: true } });
  vi.stubGlobal("megabrain", { listRecurring: async () => ({ ok: true, value: [row] }), controlRecurring });
  render(<RecurringTasks />);
  return controlRecurring;
}
afterEach(() => {
  cleanup();
  localStorage.removeItem("megabrain.jobsSchedule");
  vi.unstubAllGlobals();
});
it("показывает номер и требует явное подтверждение конкретной версии", async () => {
  const control = mount(sample);
  await screen.findByText("TR-101");
  fireEvent.click(screen.getByRole("button", { name: /Подтвердить запись/ }));
  expect(control).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Да,/ }));
  await waitFor(() => expect(control).toHaveBeenCalledWith({ id: sample.id, command: "approve", revision: 7 }));
});
it("показывает причину сбоя и доступный перезапуск", async () => {
  const control = mount({ ...sample, status: "failed", fault: "source", approval: undefined });
  await screen.findByText(/Источник недоступен/);
  fireEvent.click(screen.getByRole("button", { name: /Перезапустить/ }));
  expect(control).toHaveBeenCalledWith({ id: sample.id, command: "restart", revision: 7 });
});

it("groups transitions without inventing checks for pauses or approvals", () => {
  const history = ["waiting", "running", "waiting_approval", "waiting", "running", "waiting", "paused", "waiting", "cancelled"].map((status, i) => ({
    status,
    at: 100 + i,
    check: i === 0 ? 0 : i < 4 ? 1 : 2,
    tokens: 0,
  }));
  const r = { ...sample, history };
  expect(checksFor(r).map((e) => [e.at, e.status])).toEqual([
    [101, "waiting_approval"],
    [104, "waiting"],
  ]);
  expect(r.history).toHaveLength(9);
});
it("only plots interval estimates after the scheduled check, before expiry and within the window", () => {
  const job = { ...sample, status: "waiting", nextAt: HOUR, trigger: { kind: "interval", everyMinutes: 30 }, expiresAt: new Date(3 * HOUR).toISOString() };
  expect(estimates(job, 0, 4 * HOUR, 0)).toEqual([1.5 * HOUR, 2 * HOUR, 2.5 * HOUR]);
  expect(estimates(job, 2 * HOUR, 2.5 * HOUR, 0)).toEqual([2 * HOUR]);
  expect(estimates({ ...job, stale: true }, 0, 4 * HOUR, 0)).toEqual([]);
  expect(estimates({ ...job, trigger: sample.trigger }, 0, 4 * HOUR, 0)).toEqual([]);
  for (const status of ["expired", "paused", "running", "cancelled", "completed", "failed", "waiting_approval"])
    expect(nextCheck({ ...job, status })).toBeUndefined();
});
it("preserves search across views, supports zoom and selects the matching job without executing commands", async () => {
  const control = mount(sample);
  await screen.findByTestId("jobs-overview");
  const input = screen.getByRole("searchbox");
  fireEvent.change(input, { target: { value: "missing" } });
  expect(screen.queryByTestId("jobs-overview")).toBeNull();
  fireEvent.change(input, { target: { value: "Orders" } });
  fireEvent.click(screen.getByRole("button", { name: "Расписание" }));
  expect(screen.getByTestId("jobs-schedule")).toBeTruthy();
  expect(localStorage.getItem("megabrain.jobsSchedule")).toBe("1");
  const range = screen.getByRole("button", { name: "12 ч" });
  fireEvent.click(range);
  expect(range.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByTestId("job-lane"));
  expect(screen.getByTestId("job-details").textContent).toContain("TR-101");
  fireEvent.click(screen.getByRole("button", { name: "Подтвердить запись" }));
  fireEvent.click(screen.getByRole("button", { name: "Обзор" }));
  expect(screen.queryByRole("button", { name: /Да,/ })).toBeNull();
  expect(control).not.toHaveBeenCalled();
});
it("keeps paused jobs out of Active and sorts by the next eligible check", async () => {
  const waiting = { ...sample, approval: undefined, status: "waiting" };
  const data = [
    { ...waiting, title: "Paused", status: "paused" },
    { ...waiting, id: "a", title: "Later", nextAt: 2000 },
    { ...waiting, id: "b", title: "First", nextAt: 1000 },
  ];
  vi.stubGlobal("megabrain", { listRecurring: async () => ({ ok: true, value: data }) });
  render(<RecurringTasks />);
  await screen.findByTestId("jobs-overview");
  fireEvent.click(screen.getByRole("button", { name: /Активные/ }));
  expect(screen.queryByText("Paused")).toBeNull();
  const rows = () =>
    screen
      .getAllByRole("row")
      .slice(1)
      .map((r) => r.textContent);
  expect(rows()[0]).toContain("First");
  const sort = screen.getByRole("button", { name: /Следующая проверка/ });
  fireEvent.click(sort);
  fireEvent.click(sort);
  expect(rows()[0]).toContain("Later");
});

it("показывает маршрут и сохраняет интервал с версией поручения", async () => {
  const control = mount({
    ...sample,
    approval: undefined,
    status: "waiting",
    trigger: { kind: "interval", everyMinutes: 10 },
    expiresAt: new Date(Date.now() + 3600000).toISOString(),
    routing: { ownership: "space", destination: "thread", notifications: "attention_only" },
  });
  fireEvent.click(await screen.findByText(sample.title));
  expect(screen.getByTestId("job-details").textContent).toContain("Только ошибки и согласования");
  const input = screen.getByRole("spinbutton");
  fireEvent.change(input, { target: { value: "4" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(control).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "15" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(control).toHaveBeenCalledWith({ id: sample.id, command: "reschedule", revision: 7, everyMinutes: 15 });
});
it("наблюдатель не может менять чужое поручение", async () => {
  mount({ ...sample, approval: undefined, access: "view", status: "paused", trigger: { kind: "interval", everyMinutes: 10 } });
  fireEvent.click(await screen.findByText(sample.title));
  expect(screen.queryByRole("spinbutton")).toBeNull();
  expect(screen.queryByText("Возобновить")).toBeNull();
});

it("показывает порядок и результат этапов в карточке и истории", async () => {
  const steps: NonNullable<RecurringTask["steps"]> = [
    { kind: "read", name: "inventory", status: "completed", durationMs: 32 },
    { kind: "analyze", name: "reviewer", status: "failed", version: 3, tokens: 72 },
  ];
  mount({ ...sample, status: "failed", approval: undefined, steps, history: [{ at: 100, check: 1, status: "failed", tokens: 72, steps }] });
  fireEvent.click(await screen.findByText(sample.title));
  const results = screen.getAllByTestId("job-steps");
  expect(results).toHaveLength(2);
  expect(results[0]?.textContent).toMatch(/inventory.*reviewer.*v3.*72.*Сбой/);
});

it.each(["waiting", "running", "paused", "waiting_approval", "failed", "completed", "cancelled", "expired"])("confirms deletion of a %s job and refreshes the list", async (status) => {
  let rows = [{ ...sample, status, approval: undefined }];
  const controlRecurring = vi.fn().mockImplementation(async () => {
    rows = [];
    return { ok: true, value: { ok: true } };
  });
  vi.stubGlobal("megabrain", { listRecurring: async () => ({ ok: true, value: rows }), controlRecurring });
  render(<RecurringTasks />);
  fireEvent.click(await screen.findByRole("button", { name: "Удалить · " + sample.title }));
  expect(screen.getByRole("alert").textContent).toContain(sample.title);
  expect(controlRecurring).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Назад" }));
  expect(controlRecurring).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Удалить" }));
  fireEvent.click(screen.getByRole("button", { name: /Да, Удалить/ }));
  await waitFor(() => expect(screen.queryByTestId("job-details")).toBeNull());
  expect(controlRecurring).toHaveBeenCalledExactlyOnceWith({ id: sample.id, revision: sample.revision, command: "delete" });
  expect(screen.queryByText(sample.title)).toBeNull();
});

it.each(["view", "supervise"] as const)("does not let %s delete a teammate's job", async (access) => {
  mount({ ...sample, access, approval: undefined, status: "waiting" });
  fireEvent.click(await screen.findByRole("button", { name: "Просмотр · " + sample.title }));
  expect(screen.queryByRole("button", { name: /Удалить/ })).toBeNull();
});

it("warns that shared jobs disappear for everyone and keeps the row after an error", async () => {
  const control = mount({ ...sample, approval: undefined, status: "waiting", routing: { ownership: "space", destination: "thread", notifications: "profile" } });
  control.mockResolvedValue({ ok: false });
  fireEvent.click(await screen.findByRole("button", { name: "Удалить · " + sample.title }));
  expect(screen.getByRole("alert").textContent).toContain("у всех участников");
  fireEvent.click(screen.getByRole("button", { name: /Да, Удалить/ }));
  await screen.findByText(/Команда не выполнена/);
  expect(screen.getByTestId("job-details")).toBeTruthy();
});
