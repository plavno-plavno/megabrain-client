import { cleanup, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecurringTasks } from "./recurring-tasks";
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
