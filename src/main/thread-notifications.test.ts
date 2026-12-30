import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientCore, type Platform } from "./core.js";
import { memoryMultiCursorStore } from "./gateway/cursor-store.js";
import { CortexApi } from "./session/cortex-api.js";
import { OidcLogin } from "./session/oidc.js";
import { memorySecretStore } from "./session/secret-store.js";
import { SessionManager } from "./session/session-manager.js";
import { SpacesService } from "./spaces.js";
import type { UiEvent } from "../shared/ui.js";
import { startMockCortex, type MockCortex } from "../../test/mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../../test/mocks/mock-gateway.js";

const until = async (f: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("thread-notifications-and-receipts: ClientCore уведомления, статусы и watermark", () => {
  let cortex: MockCortex;
  let gw: MockGateway;
  let events: UiEvent[];
  let notifications: { title: string; body: string; onClick?: () => void }[];
  let badgeCount: number;
  let focused: boolean;
  let spaces: SpacesService;
  let core: ClientCore;
  let session: SessionManager;
  const userId = "user:42";

  beforeEach(async () => {
    cortex = await startMockCortex();
    gw = await startMockGateway();
    cortex.onSession = (token, s) => gw.addToken(token, s);
    events = [];
    notifications = [];
    badgeCount = 0;
    focused = true;

    const secrets = memorySecretStore();
    const cortexApi = new CortexApi(cortex.url);
    const oidc: OidcLogin = new OidcLogin({
      cortexUrl: cortex.url,
      timeoutMs: 1000,
      openBrowser: async (url) => void oidc.deliver((await fetch(url, { redirect: "manual" })).headers.get("location") as string),
    });
    session = new SessionManager({
      secrets,
      deviceIds: secrets,
      cortex: cortexApi,
      oidc,
      device: { name: "NotifTest", platform: "linux" },
    });
    spaces = new SpacesService({
      cortex: cortexApi,
      token: () => session.token,
      send: (m) => core.sendRequest(m),
      onSpaceRevoked: (n) => core.revokeSpace(n.spaceId, n.reason, n.role),
      onThreadActivity: (ev) => core.handleThreadActivity(ev),
      onThreadReadWatermark: (ev) => core.handleThreadReadWatermark(ev),
    });
    const platform: Platform = {
      notify: (title, body, onClick) => notifications.push({ title, body, ...(onClick ? { onClick } : {}) }),
      setBadgeCount: (n) => {
        badgeCount = n;
      },
      isFocused: () => focused,
      emit: (e) => void events.push(e),
      showApproval: () => undefined,
      closeApproval: () => undefined,
    };
    core = new ClientCore({
      gatewayUrl: gw.url,
      gatewayCa: gw.ca,
      session,
      cursorFor: () => memoryMultiCursorStore(),
      platform,
      roots: { announced: () => [] },
      device: { handle: () => undefined, abortAll: () => undefined },
      backoff: { baseMs: 20, maxMs: 50 },
      spaces,
      spaceTitleOf: () => "Отдел продаж",
      threadTitleOf: () => "Заказы Q4",
      currentAuthor: () => ({ kind: "user", id: userId, name: "Иван" }),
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

  it("thread-notifications-and-receipts: Сообщение треда остаётся в sending до серверного seq и переходит в прочитано по watermark", async () => {
    const { streamKey } = await core.subscribeThread("spc_1", "th_1");
    await gw.waitForRaw("space.subscribe", (m) => m.spaceId === "spc_1" && m.threadId === "th_1");

    const { clientMessageId, sent } = core.sendMessage("Готов отчёт", undefined, { spaceId: "spc_1", threadId: "th_1" });
    expect(sent).toBe(true);

    // Until the server returns an echo with seq, the thread message remains in sending status (⏱)
    expect(core.dialogStateFor(streamKey).items[0]).toMatchObject({
      kind: "user",
      id: clientMessageId,
      status: "sending",
    });

    gw.publishThread("spc_1", "th_1", {
      type: "thread.message",
      messageId: clientMessageId,
      text: "Готов отчёт",
      author: { kind: "user", id: userId, name: "Иван" },
      seq: 10,
      ts: "2026-12-11T12:00:00.000Z",
    });

    await until(() => {
      const it = core.dialogStateFor(streamKey).items[0];
      return it?.kind === "user" && it.status === "sent";
    });
    expect(core.dialogStateFor(streamKey).items[0]).toMatchObject({
      kind: "user",
      id: clientMessageId,
      status: "sent",
      seq: 10,
    });

    // Another member read up to seq=10 -> otherReadWatermark = 10
    gw.sendToUser(userId, {
      type: "thread.read_watermark",
      spaceId: "spc_1",
      threadId: "th_1",
      readerUserId: "user:7",
      readerLastReadSeq: 10,
      maxReadSeq: 10,
      maxReadByUser: userId,
      secondReadSeq: 10,
    });

    await until(() => core.dialogStateFor(streamKey).otherReadWatermark === 10);
    expect(core.dialogStateFor(streamKey).otherReadWatermark).toBe(10);
  });

  it("озвучивает только окончательный ответ, новое уведомление и запрос согласования", async () => {
    await gw.waitFor("stream.resume");
    const old = Date.now() - 120_000;
    gw.sendToUser(userId, { type: "assistant.message", responseId: "history", text: "Архив", cursor: old + "-0" });
    gw.sendToUser(userId, { type: "notification", notificationId: "old", title: "Архив", body: "", cursor: old + "-1" });
    gw.publish(userId, { type: "assistant.delta", responseId: "a", text: "Начало" });
    gw.publish(userId, { type: "assistant.message", responseId: "a", text: "Результат" });
    gw.publish(userId, { type: "assistant.message", responseId: "a", text: "Результат" });
    gw.publish(userId, { type: "approval.request", requestId: "q1", tool: "mcp_erp_po_create", args: {}, runId: "run/acme/po-1", scope: "session" });
    gw.publish(userId, { type: "notification", notificationId: "n", title: "Готово", body: "Задача" });
    await until(() => events.some(e => e.kind === "sound" && e.id === "result/n"));
    expect(events.filter(e => e.kind === "sound")).toEqual([
      { kind: "sound", cue: "message", id: "assistant/a" },
      { kind: "sound", cue: "notice", id: "approval/q1" },
      { kind: "sound", cue: "notice", id: "result/n" },
    ]);
  });

  it("в активном окне показывает только разрешённые оповещения вне читаемого треда", () => {
    const event = {
      type: "thread.activity" as const,
      spaceId: "spc_1",
      threadId: "th_2",
      seq: 5,
      messageId: "m-5",
      ts: new Date().toISOString(),
      author: { kind: "user" as const, id: "user:7", name: "Анна" },
      preview: "Срочно глянь расчёт",
      mentionedUserIds: [userId],
    };
    core.setActiveView({ focused: true, screen: "space:spc_1", spaceId: "spc_1", threadId: "th_2" });
    core.handleThreadActivity(event);
    core.setActiveView({ focused: true, screen: "dialog" });
    core.handleThreadActivity({ ...event, author: { ...event.author, id: userId } });
    core.handleThreadActivity({ ...event, notifyMode: "muted" });
    core.handleThreadActivity({ ...event, notifyMode: "mentions", mentionedUserIds: [] });
    core.handleThreadActivity({ ...event, notifyMode: "mentions" });
    expect(events.filter((e) => e.kind === "thread.activity" && e.announce)).toHaveLength(1);
    expect(events.filter((e) => e.kind === "sound" && e.cue === "message")).toHaveLength(2);
    expect(notifications).toHaveLength(0);
  });

  it("thread-notifications-and-receipts: Показ OS-уведомления вне фокуса и переход кликом в целевой тред", async () => {
    core.setActiveView({ focused: false, screen: "dialog" });
    focused = false;

    const activity = {
      type: "thread.activity" as const,
      spaceId: "spc_1",
      threadId: "th_2",
      seq: 5,
      messageId: "m-5",
      ts: "2026-12-11T12:05:00.000Z",
      author: { kind: "user" as const, id: "user:7", name: "Анна" },
      preview: "Срочно глянь расчёт",
      mentionedUserIds: [userId],
    };
    gw.sendToUser(userId, activity);

    await until(() => notifications.length === 1);
    expect(notifications[0]?.body).toContain("Анна: Срочно глянь расчёт");
    expect(badgeCount).toBe(1);

    // A repeated message within 4s is coalesced (does not spam a second banner), but increments the badge
    gw.sendToUser(userId, { ...activity, seq: 6, messageId: "m-6", preview: "Вторая строка" });
    await until(() => badgeCount === 2);
    expect(notifications).toHaveLength(1);

    // Muted mode disables OS notifications and the regular message counter
    core.setThreadNotifyModeLocal("spc_1", "th_muted", "muted");
    core.handleThreadActivity({ ...activity, threadId: "th_muted", seq: 1, mentionedUserIds: [] });
    expect(notifications).toHaveLength(1);
    expect(badgeCount).toBe(2);

    // Clicking the notification navigates to the target Space and thread
    const navigateSpy = vi.fn();
    notifications[0]?.onClick?.();
    expect(events).toContainEqual({ kind: "navigate", spaceId: "spc_1", threadId: "th_2", focusMessageId: "m-5" });
    navigateSpy();
    expect(navigateSpy).toHaveBeenCalled();
  });
});
