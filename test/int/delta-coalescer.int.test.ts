import { PROTOCOL_VERSION, type ClientHello } from "@megabrain/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GatewayConnection } from "../../src/main/gateway/connection.js";
import { memoryMultiCursorStore } from "../../src/main/gateway/cursor-store.js";
import { UiEventCoalescer } from "../../src/main/ui-event-coalescer.js";
import type { UiEvent } from "../../src/shared/ui.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";

const until = async (fn: () => boolean, ms = 5_000) => {
  const deadline = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
};

const hello = (): ClientHello => ({
  type: "client.hello",
  protocol: PROTOCOL_VERSION,
  deviceId: "dev-coalesce-1",
  capabilities: [],
  roots: [],
});

describe("GatewayConnection + UiEventCoalescer integration", () => {
  let gw: MockGateway;
  let conn: GatewayConnection | undefined;

  beforeEach(async () => {
    gw = await startMockGateway();
    gw.addToken("t1", { userId: "user:99", deviceId: "dev-coalesce-1" });
  });

  afterEach(async () => {
    conn?.stop();
    conn = undefined;
    await gw.close();
  });

  it("coalesces burst of 25 gateway assistant.delta frames and flushes cleanly before assistant.message", async () => {
    const emitted: UiEvent[] = [];
    const coalescer = new UiEventCoalescer((e) => emitted.push(e), 30);

    let receivedFromGateway = 0;
    conn = new GatewayConnection({
      url: gw.url,
      token: () => "t1",
      hello,
      cursor: memoryMultiCursorStore(),
      ca: gw.ca,
      onMessage: (m, streamKey) => {
        receivedFromGateway += 1;
        if (m.type === "assistant.delta" || m.type === "assistant.message") {
          coalescer.emit({ kind: "dialog", streamKey, event: m });
        }
      },
    });

    conn.start();
    await gw.waitFor("stream.resume");

    const tokens = Array.from({ length: 25 }, (_, i) => `tok${i + 1} `);
    for (const text of tokens) {
      gw.publish("user:99", { type: "assistant.delta", responseId: "r-burst", text });
    }
    gw.publish("user:99", {
      type: "assistant.message",
      responseId: "r-burst",
      text: tokens.join(""),
    });

    await until(() => receivedFromGateway === 26);
    await until(() => emitted.some((e) => e.kind === "dialog" && e.event.type === "assistant.message"));

    const deltaEvents = emitted.filter((e) => e.kind === "dialog" && e.event.type === "assistant.delta");
    const msgEvents = emitted.filter((e) => e.kind === "dialog" && e.event.type === "assistant.message");

    // 25 burst deltas are coalesced to far fewer IPC frames (typically 1) and never dropped.
    expect(deltaEvents.length).toBeGreaterThanOrEqual(1);
    expect(deltaEvents.length).toBeLessThan(10);
    expect(msgEvents).toHaveLength(1);

    const combinedText = deltaEvents
      .map((e) => (e.kind === "dialog" && e.event.type === "assistant.delta" ? e.event.text : ""))
      .join("");
    expect(combinedText).toBe(tokens.join(""));

    // Final assistant.message MUST arrive strictly after all coalesced delta frames.
    const lastDeltaIdx = emitted.reduce(
      (acc, e, idx) => (e.kind === "dialog" && e.event.type === "assistant.delta" ? idx : acc),
      -1,
    );
    const msgIdx = emitted.findIndex((e) => e.kind === "dialog" && e.event.type === "assistant.message");
    expect(msgIdx).toBeGreaterThan(lastDeltaIdx);

    coalescer.dispose();
  });
});
