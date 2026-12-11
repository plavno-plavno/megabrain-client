import { PROTOCOL_VERSION, type ClientHello } from "@megabrain/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GatewayConnection, type GatewayMessage } from "../../src/main/gateway/connection.js";
import { memoryCursorStore } from "../../src/main/gateway/cursor-store.js";
import { ClientCore } from "../../src/main/core.js";
import { CortexApi } from "../../src/main/session/cortex-api.js";
import { OidcLogin } from "../../src/main/session/oidc.js";
import { memorySecretStore } from "../../src/main/session/secret-store.js";
import { SessionManager } from "../../src/main/session/session-manager.js";
import { PERSONAL_STREAM_KEY, spaceStreamKey } from "../../src/shared/spaces.js";
import type { UiEvent } from "../../src/shared/ui.js";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";

const until = async (fn: () => boolean, ms = 5_000) => {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
};

const hello = (): ClientHello => ({
  type: "client.hello",
  protocol: PROTOCOL_VERSION,
  deviceId: "dev-1",
  capabilities: [],
  roots: [],
});

describe("page.progress — интеграция с GatewayConnection и ClientCore", () => {
  let gw: MockGateway;
  let cortex: MockCortex | undefined;
  let conn: GatewayConnection | undefined;
  let core: ClientCore | undefined;

  beforeEach(async () => {
    gw = await startMockGateway();
    gw.addToken("t1", { userId: "user:42", deviceId: "dev-1" });
  });

  afterEach(async () => {
    conn?.stop();
    conn = undefined;
    core?.shutdown();
    core = undefined;
    await cortex?.close();
    cortex = undefined;
    await gw.close();
  });

  it("page-generation-progress: Раздельное обновление прогресса в личном диалоге и треде пространства", async () => {
    cortex = await startMockCortex();
    let signedUserId = "user:42";
    cortex.onSession = (token, s) => {
      signedUserId = s.userId;
      gw.addToken(token, s);
    };
    const events: UiEvent[] = [];
    const secrets = memorySecretStore();
    const oidc: OidcLogin = new OidcLogin({
      cortexUrl: cortex.url,
      timeoutMs: 1000,
      openBrowser: async (url) => void oidc.deliver((await fetch(url, { redirect: "manual" })).headers.get("location") as string),
    });
    const session = new SessionManager({
      secrets,
      deviceIds: secrets,
      cortex: new CortexApi(cortex.url),
      oidc,
      device: { name: "test", platform: "linux" },
    });
    await session.login();

    core = new ClientCore({
      gatewayUrl: gw.url,
      gatewayCa: gw.ca,
      session,
      cursorFor: () => memoryCursorStore(),
      platform: {
        notify: () => undefined,
        isFocused: () => true,
        emit: (e) => events.push(e),
        showApproval: () => undefined,
        closeApproval: () => undefined,
      },
      roots: { announced: () => [] },
      device: { handle: () => undefined, abortAll: () => undefined },
    });

    await core.connect();
    await gw.waitFor("stream.resume");
    await core.subscribeThread("spc_1", "thr_1");
    await gw.waitForRaw("space.subscribe", (m) => m.spaceId === "spc_1" && m.threadId === "thr_1");

    // Publish personal progress and space thread progress.
    gw.publishExtended(signedUserId, {
      type: "page.progress",
      runId: "run_personal",
      parentRunId: "parent_personal",
      phase: "plan",
      iteration: 1,
      maxIterations: 3,
      message: "План личной презентации",
    });

    gw.publishThread("spc_1", "thr_1", {
      type: "page.progress",
      runId: "run_space",
      parentRunId: "parent_space",
      phase: "check",
      iteration: 2,
      maxIterations: 3,
      checks: { errors: 1, warnings: 2 },
      review: { overall: 4.2, pass: true },
      message: "Проверка командного дашборда",
    });

    const threadKey = spaceStreamKey("spc_1", "thr_1");
    await until(
      () =>
        core!.dialogStateFor(PERSONAL_STREAM_KEY).items.some((x) => x.kind === "page_progress" && x.id === "run_personal") &&
        core!.dialogStateFor(threadKey).items.some((x) => x.kind === "page_progress" && x.id === "run_space"),
    );

    // Streams stay strictly isolated.
    expect(core.dialogStateFor(PERSONAL_STREAM_KEY).items).toHaveLength(1);
    expect(core.dialogStateFor(PERSONAL_STREAM_KEY).items[0]).toMatchObject({
      kind: "page_progress",
      id: "run_personal",
      phase: "plan",
      iteration: 1,
      maxIterations: 3,
    });

    expect(core.dialogStateFor(threadKey).items).toHaveLength(1);
    expect(core.dialogStateFor(threadKey).items[0]).toMatchObject({
      kind: "page_progress",
      id: "run_space",
      phase: "check",
      iteration: 2,
      maxIterations: 3,
      checks: { errors: 1, warnings: 2 },
      review: { overall: 4.2, pass: true },
    });
    expect(core.dialogStateFor(spaceStreamKey("spc_1", "thr_other")).items).toHaveLength(0);
    expect(events.some((e) => e.kind === "dialog" && e.event.type === "page.progress" && e.streamKey === threadKey)).toBe(true);
  });

  it("page-generation-progress: Дедупликация повторно доставленного события page.progress с курсором", async () => {
    const received: { msg: GatewayMessage; streamKey: string }[] = [];
    const cursorStore = memoryCursorStore();
    conn = new GatewayConnection({
      url: gw.url,
      ca: gw.ca,
      token: () => "t1",
      hello,
      cursor: cursorStore,
      onMessage: (msg, streamKey) => {
        received.push({ msg, streamKey });
      },
      backoff: { baseMs: 50, maxMs: 200 },
    });
    conn.start();
    await gw.waitFor("stream.resume");

    const ev = gw.publishExtended("user:42", {
      type: "page.progress",
      runId: "run_dup",
      parentRunId: "parent_dup",
      phase: "generate",
      iteration: 1,
      maxIterations: 3,
    });
    await until(() => received.length === 1);
    expect(await cursorStore.getFor(PERSONAL_STREAM_KEY)).toBe(ev.cursor);

    // Re-deliver the exact same cursor (simulating reconnect redelivery).
    gw.sendToUser("user:42", ev);
    // Also send a subsequent valid event to ensure processing finished.
    const ev2 = gw.publishExtended("user:42", {
      type: "page.progress",
      runId: "run_dup",
      parentRunId: "parent_dup",
      phase: "check",
      iteration: 1,
      maxIterations: 3,
    });
    await until(() => received.length === 2);

    expect(received.map((r) => (r.msg as { cursor?: string }).cursor)).toEqual([ev.cursor, ev2.cursor]);
    expect(received.filter((r) => (r.msg as { cursor?: string }).cursor === ev.cursor)).toHaveLength(1);
  });

  it("page-generation-progress: Отбрасывание некорректного события page.progress без разрыва соединения", async () => {
    const received: GatewayMessage[] = [];
    conn = new GatewayConnection({
      url: gw.url,
      ca: gw.ca,
      token: () => "t1",
      hello,
      cursor: memoryCursorStore(),
      onMessage: (msg) => {
        received.push(msg);
      },
    });
    conn.start();
    await gw.waitFor("stream.resume");

    // Malformed payloads: unknown phase, missing runId, out-of-range review.overall.
    gw.sendToUser("user:42", {
      type: "page.progress",
      cursor: "bad1",
      runId: "r1",
      parentRunId: "p1",
      phase: "invented_phase",
      iteration: 1,
      maxIterations: 3,
    });
    gw.sendToUser("user:42", {
      type: "page.progress",
      cursor: "bad2",
      phase: "check",
      iteration: 1,
    });
    gw.sendToUser("user:42", {
      type: "page.progress",
      cursor: "bad3",
      runId: "r1",
      parentRunId: "p1",
      phase: "visual",
      iteration: 1,
      maxIterations: 3,
      review: { overall: 99, pass: true },
    });

    // Connection remains online and receives the next valid event cleanly.
    gw.publishExtended("user:42", {
      type: "page.progress",
      runId: "r_ok",
      parentRunId: "p_ok",
      phase: "visual",
      iteration: 1,
      maxIterations: 3,
      review: { overall: 4.5, pass: true },
    });

    await until(() => received.length === 1);
    expect(conn.online).toBe(true);
    expect(gw.connections()).toBe(1);
    expect(received[0]).toMatchObject({ type: "page.progress", runId: "r_ok", phase: "visual" });
  });
});
