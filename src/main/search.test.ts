import { describe, expect, it, vi } from "vitest";
import { WorkspaceSearch, WorkspaceSearchError } from "./search.js";

describe("src/main/search.ts — канал WorkspaceSearch (2.1)", () => {
  it("выполняет search.query и search.context с префиксом s- и дефолтами протокола", async () => {
    const sent: Record<string, unknown>[] = [];
    const search = new WorkspaceSearch({
      send: (m) => {
        sent.push(m);
        queueMicrotask(() => {
          if (m.type === "search.query") {
            search.onRaw({
              type: "search.results",
              requestId: m.requestId,
              query: m.query,
              totalByCategory: { spaces: 0, chats: 1, threads: 0, files: 1 },
              hasMore: false,
              hits: [
                {
                  id: "h-1",
                  kind: "file",
                  scope: "personal",
                  filePath: "docs/plan.md",
                  section: "docs/",
                  title: "План",
                  snippet: "Совпадение по договору",
                  titleHighlights: [],
                  snippetHighlights: [{ start: 14, end: 22 }],
                  updatedAt: "2026-12-10T10:00:00Z",
                  score: 0.9,
                },
              ],
            });
          } else if (m.type === "search.context") {
            search.onRaw({
              type: "search.context.result",
              requestId: m.requestId,
              scope: m.scope,
              spaceId: m.spaceId,
              threadId: m.threadId,
              focusMessageId: m.messageId,
              messages: [{ role: "user", id: "m-50", text: "Старое сообщение", seq: 50 }],
              hasOlder: true,
              hasNewer: true,
            });
          }
        });
        return true;
      },
    });

    const res = await search.query({ query: "  договор " });
    expect(sent[0]).toMatchObject({ type: "search.query", query: "договор", limit: 20, offset: 0 });
    expect(String(sent[0]?.requestId)).toMatch(/^s-/);
    expect(res.hits).toHaveLength(1);
    expect(res.totalByCategory.files).toBe(1);

    const ctx = await search.context({ scope: "space", spaceId: "spc_01", threadId: "thr_1", messageId: "m-50", seq: 50 });
    expect(sent[1]).toMatchObject({
      type: "search.context",
      scope: "space",
      spaceId: "spc_01",
      threadId: "thr_1",
      messageId: "m-50",
      seq: 50,
      radius: 25,
    });
    expect(String(sent[1]?.requestId)).toMatch(/^s-/);
    expect(ctx.focusMessageId).toBe("m-50");
    expect(ctx.messages[0]?.text).toBe("Старое сообщение");
    expect(search.pendingCount).toBe(0);
  });

  it("мгновенно возвращает offline при отсутствии соединения", async () => {
    const search = new WorkspaceSearch({ send: () => false });
    await expect(search.query({ query: "договор" })).rejects.toMatchObject({ code: "offline" });
    await expect(
      search.context({ scope: "personal", conversationId: "conv-1", messageId: "m-1" }),
    ).rejects.toBeInstanceOf(WorkspaceSearchError);
    expect(search.pendingCount).toBe(0);
  });

  it("коррелирует серверные ошибки по ref и отклоняет невалидные ответы", async () => {
    const sent: Record<string, unknown>[] = [];
    const search = new WorkspaceSearch({
      send: (m) => {
        sent.push(m);
        return true;
      },
    });

    const p1 = search.query({ query: "тест" });
    const req1 = String(sent[0]?.requestId);
    expect(search.onError({ code: "forbidden", message: "no access", ref: "other-id" })).toBe(false);
    expect(search.onError({ code: "forbidden", message: "no access", ref: req1 })).toBe(true);
    await expect(p1).rejects.toMatchObject({ code: "forbidden", message: "no access" });

    // Invalid payload rejects only the correlated request
    const p2 = search.query({ query: "плохой ответ" });
    const req2 = String(sent[1]?.requestId);
    expect(search.onRaw({ type: "search.results", requestId: req2, hits: "not-an-array" })).toBe(true);
    await expect(p2).rejects.toMatchObject({ code: "invalid_response" });

    // Unrelated raw frames are ignored
    expect(search.onRaw({ type: "conversations.listing", requestId: "c-1" })).toBe(false);
    expect(search.pendingCount).toBe(0);
  });

  it("завершает запросы по таймауту и при abortAll без утечки таймеров", async () => {
    vi.useFakeTimers();
    try {
      const search = new WorkspaceSearch({ send: () => true, timeoutMs: 250 });

      const timedOut = search.query({ query: "долго" });
      const expectTimeout = expect(timedOut).rejects.toMatchObject({ code: "timeout" });
      await vi.advanceTimersByTimeAsync(250);
      await expectTimeout;
      expect(search.pendingCount).toBe(0);

      const p1 = search.query({ query: "разрыв 1" });
      const p2 = search.context({ scope: "personal", conversationId: "c-1", messageId: "m-1" });
      expect(search.pendingCount).toBe(2);
      search.abortAll("connection lost");
      expect(search.pendingCount).toBe(0);
      await expect(p1).rejects.toMatchObject({ code: "unavailable", message: "connection lost" });
      await expect(p2).rejects.toMatchObject({ code: "unavailable", message: "connection lost" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
