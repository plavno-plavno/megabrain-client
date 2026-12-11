import { describe, expect, it } from "vitest";
import { ApprovalQueue } from "./approvals.js";

const make = () => {
  const win = {
    shown: 0,
    closed: 0,
    show() {
      this.shown += 1;
    },
    close() {
      this.closed += 1;
    },
  };
  const sent: [string, string][] = [];
  const q = new ApprovalQueue(win, (id, d) => {
    sent.push([id, d]);
    return true;
  });
  return { q, win, sent };
};
const req = (requestId: string, scope: "call" | "session" = "call") => ({ requestId, tool: "mcp_erp_po_create", args: { supplier: "Ромашка" }, runId: "run/acme/x", scope });

describe("окно согласования", () => {
  it("approvals: Одобрение на один вызов — окно показывает область call и фактические аргументы", () => {
    const { q } = make();
    q.addServer(req("q1", "call"));
    expect(q.current()).toMatchObject({ kind: "server", scope: "call", tool: "mcp_erp_po_create" });
    expect((q.current() as { args: string }).args).toContain('"supplier": "Ромашка"');
  });

  it("approvals: Одобрение на всю сессию — окно показывает область session", () => {
    const { q } = make();
    q.addServer(req("q2", "session"));
    expect(q.current()).toMatchObject({ scope: "session" });
  });

  it("approvals: Пользователь разрешил — решение уходит ровно один раз, затем окно закрывается", () => {
    const { q, win, sent } = make();
    q.addServer(req("q1"));
    expect(q.decide("approve")).toBe(true);
    expect(q.decide("approve")).toBe(false);
    expect(sent).toEqual([["q1", "approve"]]);
    expect(win.closed).toBe(1);
  });

  it("approvals: Окно закрыто без решения — закрытие окна без решения оставляет запрос ожидающим, решения не отправляется", () => {
    const { q, sent } = make();
    q.addServer(req("q1"));
    q.windowClosed();
    expect(sent).toEqual([]);
    expect(q.current()).toBeNull();
    q.reopen(req("q1"));
    expect(q.current()).toMatchObject({ requestId: "q1" });
  });

  it("approvals: Запрос решён с телефона — запрос, решённый на другом устройстве, снимается из окна", () => {
    const { q, win } = make();
    q.addServer(req("q1"));
    q.addServer(req("q2"));
    q.remove("q1");
    expect(q.current()).toMatchObject({ requestId: "q2" });
    q.remove("q2");
    expect(q.current()).toBeNull();
    expect(win.closed).toBe(1);
  });

  it("approvals: Согласование отправки файла — полный путь в окне; закрытое окно — отказ, решение — по кнопке", async () => {
    const { q } = make();
    const c = { callId: "u1", rootName: "Документы", absPath: "/home/u/Документы/a.pdf", size: 10, target: "inbox/a.pdf" };
    const p1 = q.askUpload(c, new AbortController().signal);
    expect(q.current()).toMatchObject({ kind: "upload", absPath: "/home/u/Документы/a.pdf" });
    q.windowClosed();
    expect(await p1).toBe(false);
    const p2 = q.askUpload({ ...c, callId: "u2" }, new AbortController().signal);
    q.decide("approve");
    expect(await p2).toBe(true);
  });

  it("approvals: Пользователь отклонил — approval.decision с отказом", () => {
    const { q, sent } = make();
    q.addServer(req("q9"));
    q.decide("reject");
    expect(sent).toEqual([["q9", "reject"]]);
  });

  it("контекст пространства: добавляет spaceName, threadName и initiatedBy только для запросов пространства", () => {
    const sent: [string, string][] = [];
    const win = { shown: 0, closed: 0, show() { this.shown += 1; }, close() { this.closed += 1; } };
    const q = new ApprovalQueue(win, (id, d) => (sent.push([id, d]), true), {
      resolveSpace: (a) => (a.spaceId === "spc_1" ? { spaceName: "Product Alpha", threadName: "Релиз Q4" } : {}),
    });

    q.addServer({ ...req("sp1"), spaceId: "spc_1", threadId: "th_2", initiatedBy: "Анна" });
    expect(q.current()).toMatchObject({
      kind: "server",
      requestId: "sp1",
      spaceId: "spc_1",
      threadId: "th_2",
      spaceName: "Product Alpha",
      threadName: "Релиз Q4",
      initiatedBy: "Анна",
    });
    expect(q.decide("approve")).toBe(true);

    q.addServer(req("p1"));
    const personal = q.current() as Record<string, unknown>;
    expect(personal).toMatchObject({ kind: "server", requestId: "p1", tool: "mcp_erp_po_create" });
    expect(personal.spaceId).toBeUndefined();
    expect(personal.spaceName).toBeUndefined();
    expect(personal.threadName).toBeUndefined();
    expect(personal.initiatedBy).toBeUndefined();
  });

  it("viewer не может открывать и решать согласования пространства", () => {
    let role: "editor" | "viewer" = "viewer";
    const sent: [string, string][] = [];
    const win = { shown: 0, closed: 0, show() { this.shown += 1; }, close() { this.closed += 1; } };
    const q = new ApprovalQueue(win, (id, d) => (sent.push([id, d]), true), {
      canDecide: (a) => !a.spaceId || role !== "viewer",
    });

    const a = { ...req("sp-v1"), spaceId: "spc_1", threadId: "th_1" };
    q.addServer(a);
    q.reopen(a);
    expect(q.size).toBe(0);
    expect(win.shown).toBe(0);

    // If the role was downgraded to viewer while the window is already open, decide blocks and does not submit a decision.
    role = "editor";
    q.addServer(a);
    expect(q.size).toBe(1);
    role = "viewer";
    expect(q.decide("approve")).toBe(false);
    expect(sent).toEqual([]);
  });
});
