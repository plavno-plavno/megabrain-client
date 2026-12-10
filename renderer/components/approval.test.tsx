import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApprovalApi, ApprovalView } from "@/lib/api";
import { ApprovalScreen } from "./approval";

function mountApproval(view: ApprovalView | null) {
  const decide = vi.fn(async (_d: "approve" | "reject") => true);
  let currentView = view;
  const api: ApprovalApi = {
    current: async () => currentView,
    decide: async (d) => {
      await decide(d);
      currentView = null;
      return true;
    },
    language: async () => "ru",
    onChange: () => () => undefined,
  };
  (globalThis as { megabrainApproval?: ApprovalApi }).megabrainApproval = api;
  render(<ApprovalScreen />);
  return { decide };
}

describe("ApprovalScreen", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrainApproval?: ApprovalApi }).megabrainApproval;
  });

  it("collaborative-spaces-ui: Открытие запроса согласования из треда совместного пространства", async () => {
    const { decide } = mountApproval({
      kind: "server",
      requestId: "req-sp-1",
      tool: "crm.update_deal",
      args: '{\n  "dealId": "d-42"\n}',
      scope: "call",
      runId: "run-9",
      agent: "sales-helper v2",
      spaceId: "spc_1",
      threadId: "th_2",
      spaceName: "Отдел продаж",
      threadName: "Сделка Acme",
      initiatedBy: "Анна",
    });

    expect((await screen.findByTestId("approval-space")).textContent).toBe("Отдел продаж");
    expect(screen.getByTestId("approval-thread").textContent).toBe("Сделка Acme");
    expect(screen.getByTestId("approval-initiator").textContent).toBe("Анна");
    expect(screen.getByTestId("approval-tool").textContent).toBe("crm.update_deal");
    expect(screen.getByTestId("approval-args").textContent).toContain('"dealId": "d-42"');
    expect(screen.getByTestId("approval-scope").textContent).toBeTruthy();

    fireEvent.click(screen.getByTestId("approval-approve"));
    await waitFor(() => expect(decide).toHaveBeenCalledWith("approve"));
  });

  it("collaborative-spaces-ui: Сохранение прежнего вида согласования для личного диалога", async () => {
    const { decide } = mountApproval({
      kind: "server",
      requestId: "req-p-1",
      tool: "mcp_erp_po_create",
      args: '{\n  "supplier": "Ромашка"\n}',
      scope: "session",
      runId: "run-personal-1",
    });

    expect((await screen.findByTestId("approval-tool")).textContent).toBe("mcp_erp_po_create");
    expect(screen.getByTestId("approval-scope").textContent).toBeTruthy();
    expect(screen.getByTestId("approval-args").textContent).toContain("Ромашка");
    expect(screen.queryByTestId("approval-space")).toBeNull();
    expect(screen.queryByTestId("approval-thread")).toBeNull();
    expect(screen.queryByTestId("approval-initiator")).toBeNull();

    fireEvent.click(screen.getByTestId("approval-reject"));
    await waitFor(() => expect(decide).toHaveBeenCalledWith("reject"));
  });
});
