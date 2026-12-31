import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClientCore, type Platform } from "../../src/main/core.js";
import { memoryCursorStore } from "../../src/main/gateway/cursor-store.js";
import { CortexApi } from "../../src/main/session/cortex-api.js";
import { OidcLogin } from "../../src/main/session/oidc.js";
import { memorySecretStore } from "../../src/main/session/secret-store.js";
import { SessionManager } from "../../src/main/session/session-manager.js";
import type { UiEvent } from "../../src/shared/ui.js";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";

const until = async (f: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("ядро main: сессия + соединение + лента", () => {
  let cortex: MockCortex;
  let gw: MockGateway;
  let events: UiEvent[];
  let aborted: string[];
  let calls: string[];
  let focused: boolean;
  let notes: string[];
  let shown: string[];
  let closed: string[];
  let core: ClientCore;
  let session: SessionManager;
  let roots: { id: string; name: string; path: string }[];

  beforeEach(async () => {
    cortex = await startMockCortex();
    gw = await startMockGateway();
    cortex.onSession = (token, s) => gw.addToken(token, s);
    events = [];
    aborted = [];
    calls = [];
    notes = [];
    shown = [];
    closed = [];
    focused = true;
    roots = [{ id: "r1", name: "Документы", path: "/home/u/Документы" }];
    const secrets = memorySecretStore();
    const oidc: OidcLogin = new OidcLogin({
      cortexUrl: cortex.url,
      timeoutMs: 1000,
      openBrowser: async (url) => void oidc.deliver((await fetch(url, { redirect: "manual" })).headers.get("location") as string),
    });
    session = new SessionManager({ secrets, deviceIds: secrets, cortex: new CortexApi(cortex.url), oidc, device: { name: "Тест", platform: "linux" } });
    const platform: Platform = {
      notify: (title) => void notes.push(title),
      isFocused: () => focused,
      emit: (e) => void events.push(e),
      showApproval: (a) => void shown.push(a.requestId),
      closeApproval: (id) => void closed.push(id),
    };
    core = new ClientCore({
      gatewayUrl: gw.url,
      gatewayCa: gw.ca,
      session,
      cursorFor: () => memoryCursorStore(),
      platform,
      roots: { announced: () => roots },
      device: { handle: (c) => void calls.push(c.callId), abortAll: (r) => void aborted.push(r) },
      backoff: { baseMs: 20, maxMs: 50 },
    });
    await session.login();
    await core.connect();
    await until(() => core.status().connection === "online");
  });
  afterEach(async () => {
    core.shutdown();
    await gw.close();
    await cortex.close();
  });

  const userId = "user:42";
  const helloOf = () => gw.received.filter((r) => r.message.type === "client.hello").map((r) => r.message);

  it("client.hello: deviceId сессии, инструменты этапа и папки; без папок — без инструментов", async () => {
    expect(helloOf()[0]).toMatchObject({ deviceId: session.snapshot().deviceId, capabilities: ["fs.list", "fs.stat", "fs.search", "fs.read", "fs.upload"], roots });
    roots = [];
    core.announce();
    await until(() => helloOf().length === 2);
    expect(helloOf()[1]).toMatchObject({ capabilities: [], roots: [] });
  });

  it("device.call приходит по исходящему соединению и передаётся конвейеру", async () => {
    gw.deviceCall(session.snapshot().deviceId as string, { callId: "k1", tool: "fs.list", args: { root: "r1", path: "" }, deadline: new Date(Date.now() + 25_000).toISOString() });
    await until(() => calls.length === 1);
    expect(calls).toEqual(["k1"]);
  });

  it("gateway-connection: Сессия отозвана на шлюзе — без повторов, токен удалён, экран входа, локальные вызовы прекращены", async () => {
    const token = session.token as string;
    gw.revoke(token);
    await until(() => core.status().session.state === "signed_out");
    expect(session.token).toBeUndefined();
    expect(core.status().session.reason?.kind).toBe("revoked");
    expect(aborted).toEqual(["session revoked"]);
    expect(events.some((e) => e.kind === "dialog.reset")).toBe(true);
    const n = gw.received.length;
    await new Promise((r) => setTimeout(r, 200));
    expect(gw.received.length).toBe(n); // no reconnects
  });

  it("conversation: Реплика при активном соединении — user.message уходит, реплика в ленте отправлена", async () => {
    const { clientMessageId, sent } = core.sendMessage("Привет");
    expect(sent).toBe(true);
    await until(() => gw.received.some((r) => r.message.type === "user.message"));
    expect(core.dialogState.items).toContainEqual({ kind: "user", id: clientMessageId, text: "Привет", status: "sent", ts: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
  });

  it("неотправленная реплика отмечается, ручной повтор отправляет тот же clientMessageId", async () => {
    gw.drop();
    await gw.stop();
    await until(() => core.status().connection !== "online");
    const { clientMessageId, sent } = core.sendMessage("Сколько болтов?");
    expect(sent).toBe(false);
    await gw.start();
    await until(() => core.status().connection === "online");
    expect(core.retryMessage(clientMessageId)).toBe(true);
    await until(() => gw.received.some((r) => r.message.type === "user.message"));
    const msgs = gw.received.filter((r) => r.message.type === "user.message").map((r) => r.message);
    expect(msgs).toEqual([{ type: "user.message", clientMessageId, text: "Сколько болтов?" }]);
  });

  it("согласование: окно открывается, решение уходит один раз; уведомление ОС при неактивном окне", async () => {
    focused = false;
    gw.publish(userId, { type: "approval.request", requestId: "q1", tool: "fs.upload", args: { path: "a.pdf" }, runId: "harness/acme/user:42", scope: "call" } as never);
    await until(() => shown.length === 1);
    expect(notes).toEqual(["Approval required"]);
    expect(core.decide("q1", "approve")).toBe(true);
    expect(core.decide("q1", "approve")).toBe(false);
    await until(() => gw.received.some((r) => r.message.type === "approval.decision"));
    expect(gw.received.filter((r) => r.message.type === "approval.decision")).toHaveLength(1);
    gw.publish(userId, { type: "approval.resolved", requestId: "q1", outcome: "approved" } as never);
    await until(() => closed.includes("q1"));
  });

  it("local-access-security: Выход из учётной записи; gateway-connection: Приложение закрыто во время задачи фермы — вызовы прекращены, соединение закрыто, токен удалён; закрытие приложения не шлёт task.cancel", async () => {
    core.shutdown();
    expect(gw.received.some((r) => r.message.type === "task.cancel")).toBe(false);
    await core.logout();
    expect(session.token).toBeUndefined();
    expect(aborted).toEqual(["app closing", "signed out"]);
  });

  it("4.5, 5.4: уведомление ОС — только при неактивном окне", async () => {
    focused = true;
    gw.publish(userId, { type: "notification", notificationId: "n1", title: "Готово", body: "Заказ создан" });
    await until(() => core.dialogState.items.some((i) => i.id === "n1"));
    focused = false;
    gw.publish(userId, { type: "notification", notificationId: "n2", title: "Готово 2", body: "Заказ создан" });
    await until(() => notes.length === 1);
    expect(notes).toEqual(["Готово 2"]);
  });

  it("approvals: Перезапуск при ожидающем запросе — ожидающие запросы после перезапуска приходят в снимке и открывают окно; решённые на другом устройстве закрываются", async () => {
    gw.publish(userId, { type: "approval.request", requestId: "q7", tool: "fs.upload", args: {}, runId: "r", scope: "call" } as never);
    await until(() => shown.includes("q7"));
    gw.setRetainFrom(userId, 100, { messages: [], tasks: [], pendingApprovals: [{ requestId: "q8", tool: "mcp_erp_po_create", args: {}, runId: "run/acme/y", scope: "call" }] });
    gw.drop();
    await until(() => shown.includes("q8"));
    await until(() => closed.includes("q7"));
    expect(core.pendingApprovals().map((a) => a.requestId)).toEqual(["q8"]);
  });
});

describe("4.6: загрузка диалога с сервера при старте", () => {
  it("conversation: Диалог начат на другом устройстве; conversation: Перезапуск приложения — два экземпляра клиента одного пользователя видят одинаковую ленту", async () => {
    const cortex = await startMockCortex();
    const gw = await startMockGateway();
    cortex.onSession = (token, s) => gw.addToken(token, s);
    gw.publish("user:42", { type: "assistant.message", responseId: "r0", text: "Вчерашний ответ" });
    const cores: ClientCore[] = [];
    try {
      for (let i = 0; i < 2; i += 1) {
        const secrets = memorySecretStore();
        const oidc: OidcLogin = new OidcLogin({
          cortexUrl: cortex.url,
          openBrowser: async (url) => void oidc.deliver((await fetch(url, { redirect: "manual" })).headers.get("location") as string),
        });
        const session = new SessionManager({ secrets, deviceIds: secrets, cortex: new CortexApi(cortex.url), oidc, device: { name: `d${i}`, platform: "linux" } });
        await session.login();
        const platform: Platform = { notify: () => {}, isFocused: () => true, emit: () => {}, showApproval: () => {}, closeApproval: () => {} };
        const c = new ClientCore({
          gatewayUrl: gw.url,
          gatewayCa: gw.ca,
          session,
          cursorFor: () => memoryCursorStore(),
          platform,
          roots: { announced: () => [] },
          device: { handle: () => {}, abortAll: () => {} },
        });
        await c.connect();
        cores.push(c);
      }
      gw.publish("user:42", { type: "assistant.message", responseId: "r1", text: "Новый ответ" });
      await until(() => cores.every((c) => c.dialogState.items.length === 2));
      expect(cores[0]?.dialogState.items).toEqual(cores[1]?.dialogState.items);
    } finally {
      for (const c of cores) c.shutdown();
      await gw.close();
      await cortex.close();
    }
  });
});
