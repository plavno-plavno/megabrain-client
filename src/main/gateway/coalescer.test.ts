import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_DELTA_COALESCE_MS, UiEventCoalescer } from "../ui-event-coalescer.js";
import { withExtensions } from "../../shared/space-files.js";
import { PERSONAL_STREAM_KEY } from "../../shared/spaces.js";
import type { UiEvent } from "../../shared/ui.js";

function deltaEvent(
  text: string,
  cursor: string,
  opts: { streamKey?: string; responseId?: string; runId?: string } = {},
): UiEvent {
  return {
    kind: "dialog",
    streamKey: opts.streamKey ?? PERSONAL_STREAM_KEY,
    event: {
      type: "assistant.delta",
      cursor,
      responseId: opts.responseId ?? "resp-1",
      text,
      ...(opts.runId ? { runId: opts.runId } : {}),
    } as Extract<UiEvent, { kind: "dialog" }>["event"],
  };
}

describe("client-ui-performance: Коалесценция частых токенов в главном процессе и отсутствие повторного разбора StreamEvent", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces 20 consecutive assistant.delta events within 25 ms into a single IPC event preserving text order and cursor", () => {
    const emitted: UiEvent[] = [];
    const coalescer = new UiEventCoalescer((e) => emitted.push(e), DEFAULT_DELTA_COALESCE_MS);

    expect(DEFAULT_DELTA_COALESCE_MS).toBeGreaterThanOrEqual(16);
    expect(DEFAULT_DELTA_COALESCE_MS).toBeLessThanOrEqual(32);

    for (let i = 1; i <= 20; i += 1) {
      coalescer.emit(deltaEvent(`t${i} `, `c${i}`, { runId: "run-1" }));
      vi.advanceTimersByTime(1);
    }

    // Before the 24 ms window expires, no IPC event has been flushed yet.
    expect(emitted.length).toBeLessThanOrEqual(1);

    vi.advanceTimersByTime(DEFAULT_DELTA_COALESCE_MS);
    expect(emitted).toHaveLength(1);
    const [first] = emitted;
    expect(first?.kind).toBe("dialog");
    if (first?.kind === "dialog" && first.event.type === "assistant.delta") {
      expect(first.event.text).toBe(Array.from({ length: 20 }, (_, i) => `t${i + 1} `).join(""));
      expect(first.event.cursor).toBe("c20");
    } else {
      throw new Error("expected assistant.delta");
    }
  });

  it("flushes buffered delta immediately before assistant.message or any other event to preserve ordering", () => {
    const emitted: UiEvent[] = [];
    const coalescer = new UiEventCoalescer((e) => emitted.push(e), 24);

    coalescer.emit(deltaEvent("Hello ", "c1", { runId: "run-1" }));
    coalescer.emit(deltaEvent("world", "c2", { runId: "run-1" }));
    expect(emitted).toHaveLength(0);

    coalescer.emit({
      kind: "dialog",
      streamKey: PERSONAL_STREAM_KEY,
      event: {
        type: "assistant.message",
        cursor: "c3",
        responseId: "resp-1",
        text: "Hello world",
      },
    });

    expect(emitted).toHaveLength(2);
    expect(emitted[0]?.kind === "dialog" && emitted[0].event.type).toBe("assistant.delta");
    if (emitted[0]?.kind === "dialog" && emitted[0].event.type === "assistant.delta") {
      expect(emitted[0].event.text).toBe("Hello world");
    }
    expect(emitted[1]?.kind === "dialog" && emitted[1].event.type).toBe("assistant.message");

    // Timer must be cancelled after immediate flush — advancing timers emits nothing extra.
    vi.advanceTimersByTime(100);
    expect(emitted).toHaveLength(2);
  });

  it("flushes previous bucket immediately when streamKey or runId changes", () => {
    const emitted: UiEvent[] = [];
    const coalescer = new UiEventCoalescer((e) => emitted.push(e), 24);

    coalescer.emit(deltaEvent("a1", "c1", { streamKey: "personal", runId: "run-a" }));
    coalescer.emit(deltaEvent("a2", "c2", { streamKey: "personal", runId: "run-a" }));
    coalescer.emit(deltaEvent("b1", "c3", { streamKey: "space:s1:t1", runId: "run-b" }));

    expect(emitted).toHaveLength(1);
    if (emitted[0]?.kind === "dialog" && emitted[0].event.type === "assistant.delta") {
      expect(emitted[0].streamKey).toBe("personal");
      expect(emitted[0].event.text).toBe("a1a2");
    }

    vi.advanceTimersByTime(24);
    expect(emitted).toHaveLength(2);
    if (emitted[1]?.kind === "dialog" && emitted[1].event.type === "assistant.delta") {
      expect(emitted[1].streamKey).toBe("space:s1:t1");
      expect(emitted[1].event.text).toBe("b1");
    }
  });

  it("dispose() drops pending timer and buffered event without throwing", () => {
    const emitted: UiEvent[] = [];
    const coalescer = new UiEventCoalescer((e) => emitted.push(e), 24);
    coalescer.emit(deltaEvent("pending", "c1"));
    coalescer.dispose();
    vi.advanceTimersByTime(100);
    expect(emitted).toHaveLength(0);
  });

  it("GatewayConnection.process avoids redundant StreamEvent.safeParse validation", () => {
    const src = readFileSync(resolve(process.cwd(), "src/main/gateway/connection.ts"), "utf8");
    expect(src).not.toContain("StreamEvent.safeParse");
    expect(src).toContain("STREAM_EVENT_TYPES.has");
  });

  it("withExtensions fast-path preserves context fields on assistant.delta without losing streamKey/runId/author", () => {
    const parsed = { type: "assistant.delta" as const, cursor: "c1", responseId: "r1", text: "hi" };
    const plain = withExtensions(parsed, { ...parsed });
    expect(plain).toBe(parsed);

    const rawWithCtx = {
      ...parsed,
      streamKey: "space:sp1:thread:th1",
      spaceId: "sp1",
      threadId: "th1",
      runId: "run-9",
      author: { kind: "agent" as const, id: "agent:analyst", name: "Analyst" },
    };
    const enriched = withExtensions(parsed, rawWithCtx) as Record<string, unknown>;
    expect(enriched.streamKey).toBe("space:sp1:thread:th1");
    expect(enriched.spaceId).toBe("sp1");
    expect(enriched.threadId).toBe("th1");
    expect(enriched.runId).toBe("run-9");
    expect(enriched.author).toEqual({ kind: "agent", id: "agent:analyst", name: "Analyst" });
  });
});
