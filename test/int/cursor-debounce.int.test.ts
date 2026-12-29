import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROTOCOL_VERSION, type ClientHello } from "@megabrain/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayConnection } from "../../src/main/gateway/connection.js";
import { fileMultiCursorStore } from "../../src/main/gateway/cursor-store.js";
import { PERSONAL_STREAM_KEY } from "../../src/shared/spaces.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";

const until = async (fn: () => boolean, ms = 5_000) => {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 15));
  }
};

const hello = (): ClientHello => ({
  type: "client.hello",
  protocol: PROTOCOL_VERSION,
  deviceId: "dev-debounce-1",
  capabilities: [],
  roots: [],
});

describe("GatewayConnection + fileMultiCursorStore: дебаунс дельт и сброс на контрольных точках", () => {
  let gw: MockGateway;
  let conn: GatewayConnection | undefined;
  let dir: string;

  beforeEach(async () => {
    gw = await startMockGateway();
    gw.addToken("t1", { userId: "user:42", deviceId: "dev-debounce-1" });
    dir = await mkdtemp(join(tmpdir(), "mb-int-cursor-"));
  });

  afterEach(async () => {
    conn?.stop();
    await conn?.flushCursors();
    conn = undefined;
    await gw.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("коалесцирует 50 стриминговых assistant.delta без записи на диск и немедленно сбрасывает на assistant.message и quota.exceeded", async () => {
    const file = join(dir, "cursors.json");
    const writeSpy = vi.fn(writeFile);
    const store = fileMultiCursorStore(file, {
      debounceMs: 900,
      io: { writeFile: writeSpy as typeof writeFile },
    });

    let seenCount = 0;
    let lastType = "";
    conn = new GatewayConnection({
      url: gw.url,
      token: () => "t1",
      hello,
      cursor: store,
      ca: gw.ca,
      onMessage: (m) => {
        seenCount += 1;
        lastType = m.type;
      },
    });
    conn.start();
    await gw.waitFor("stream.resume");

    for (let i = 1; i <= 50; i += 1) {
      gw.publish("user:42", { type: "assistant.delta", responseId: "r1", text: `t${i} ` });
    }
    await until(() => seenCount === 50);

    // Latest cursor is immediately available in memory while disk writes remain coalesced (<= 1, here 0 before timer).
    expect(await store.getFor(PERSONAL_STREAM_KEY)).toBe("c50");
    expect(writeSpy.mock.calls.length).toBeLessThanOrEqual(1);

    // Final assistant.message triggers an immediate flush without waiting for the 900 ms debounce timer.
    const writesBeforeCheckpoint = writeSpy.mock.calls.length;
    gw.publish("user:42", { type: "assistant.message", responseId: "r1", text: "done" });
    await until(() => seenCount === 51 && lastType === "assistant.message");
    await until(() => writeSpy.mock.calls.length > writesBeforeCheckpoint);

    const afterMsg = JSON.parse(await readFile(file, "utf8")) as { cursors: Record<string, string> };
    expect(afterMsg.cursors[PERSONAL_STREAM_KEY]).toBe("c51");

    // quota.exceeded is also an immediate flush checkpoint.
    const writesBeforeQuota = writeSpy.mock.calls.length;
    gw.publishQuotaExceeded("user:42", {
      scope: "user",
      window: "session",
      limit: 1000,
      used: 1000,
      remaining: 0,
      resetsAt: "2026-12-18T00:00:00.000Z",
    });
    await until(() => lastType === "quota.exceeded");
    await until(() => writeSpy.mock.calls.length > writesBeforeQuota);

    const afterQuota = JSON.parse(await readFile(file, "utf8")) as { cursors: Record<string, string> };
    expect(afterQuota.cursors[PERSONAL_STREAM_KEY]).toBe("c52");
  });

  it("немедленно сбрасывает курсор на stream.snapshot и при stop()", async () => {
    const file = join(dir, "cursors.json");
    const writeSpy = vi.fn(writeFile);
    const store = fileMultiCursorStore(file, {
      debounceMs: 900,
      io: { writeFile: writeSpy as typeof writeFile },
    });
    await store.setFor(PERSONAL_STREAM_KEY, "c1");
    await store.flush();
    writeSpy.mockClear();

    for (let i = 0; i < 3; i += 1) gw.publish("user:42", { type: "assistant.delta", responseId: "r0", text: `${i}` });
    gw.setRetainFrom("user:42", 2, {
      messages: [{ role: "assistant", id: "r0", text: "snapshot" }],
      pendingApprovals: [],
      tasks: [],
    });

    const received: string[] = [];
    conn = new GatewayConnection({
      url: gw.url,
      token: () => "t1",
      hello,
      cursor: store,
      ca: gw.ca,
      onMessage: (m) => {
        received.push(m.type);
      },
    });
    conn.start();
    await until(() => received.includes("stream.snapshot"));
    await until(() => writeSpy.mock.calls.length >= 1);

    const afterSnap = JSON.parse(await readFile(file, "utf8")) as { cursors: Record<string, string> };
    expect(afterSnap.cursors[PERSONAL_STREAM_KEY]).toBe("c3");

    // Emit a debounced delta and immediately call stop() -> flushCursors() persists c4 without waiting 900ms.
    const writesBeforeDelta = writeSpy.mock.calls.length;
    gw.publish("user:42", { type: "assistant.delta", responseId: "r1", text: "pending" });
    await until(() => received.includes("assistant.delta"));
    expect(writeSpy.mock.calls.length).toBe(writesBeforeDelta);

    conn.stop();
    await conn.flushCursors();
    expect(writeSpy.mock.calls.length).toBe(writesBeforeDelta + 1);
    const afterStop = JSON.parse(await readFile(file, "utf8")) as { cursors: Record<string, string> };
    expect(afterStop.cursors[PERSONAL_STREAM_KEY]).toBe("c4");
  });
});
