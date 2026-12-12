import { describe, expect, it } from "vitest";
import {
  inferSearchFileSection,
  SearchContextFrame,
  SearchContextInput,
  SearchContextReply,
  SearchHit,
  SearchQueryFrame,
  SearchQueryInput,
  SearchResultsReply,
} from "./search.js";

describe("src/shared/search.ts — схемы протокола поиска (1.1)", () => {
  it("валидирует корректные search.query и отклоняет невалидные", () => {
    expect(SearchQueryInput.parse({ query: "  договор ромашка  " })).toEqual({ query: "договор ромашка" });
    expect(
      SearchQueryFrame.parse({
        type: "search.query",
        requestId: "s-1",
        query: "отчёт",
        types: ["file", "thread_message"],
        spaceId: "spc_01",
        limit: 20,
        offset: 40,
      }),
    ).toMatchObject({ type: "search.query", requestId: "s-1", limit: 20, offset: 40 });

    expect(SearchQueryInput.safeParse({ query: "" }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "   " }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "a".repeat(201) }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "ok", types: [] }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "ok", types: ["unknown"] }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "ok", limit: 0 }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "ok", limit: 51 }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "ok", offset: -1 }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "ok", offset: 10_001 }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "ok", spaceId: "../escape" }).success).toBe(false);
    expect(SearchQueryInput.safeParse({ query: "ok", extra: true }).success).toBe(false);
  });

  it("валидирует search.results и элементы SearchHit всех 6 типов", () => {
    const reply = SearchResultsReply.parse({
      type: "search.results",
      requestId: "s-2",
      query: "ромашка",
      totalByCategory: { spaces: 1, chats: 2, threads: 2, files: 1 },
      hasMore: true,
      hits: [
        {
          id: "hit-space-1",
          kind: "space",
          scope: "space",
          spaceId: "spc_01",
          spaceTitle: "Ромашка",
          spaceRole: "owner",
          title: "Ромашка",
          snippet: "Совместное пространство проекта",
          titleHighlights: [{ start: 0, end: 7 }],
          snippetHighlights: [],
          updatedAt: "2026-12-10T10:00:00Z",
          score: 0.98,
        },
        {
          id: "hit-file-1",
          kind: "file",
          scope: "space",
          spaceId: "spc_01",
          spaceTitle: "Ромашка",
          filePath: "artifacts/page-builder/r1/deck.html",
          section: "artifacts/",
          mediaType: "text/html",
          reportPath: "artifacts/page-builder/r1/deck.report.json",
          title: "Презентация Ромашка",
          snippet: "Сводка показателей",
          titleHighlights: [{ start: 12, end: 19 }],
          snippetHighlights: [{ start: 0, end: 6 }],
          author: { kind: "agent", id: "page-builder", name: "Page Builder" },
          updatedAt: "2026-12-10T11:00:00Z",
          score: 0.91,
        },
      ],
    });
    expect(reply.hits).toHaveLength(2);
    expect(reply.hasMore).toBe(true);

    // Rejects invalid path, negative highlight, NaN score
    expect(
      SearchHit.safeParse({
        id: "bad-1",
        kind: "file",
        scope: "personal",
        filePath: ".derived/docs/a.txt",
        title: "a",
        snippet: "b",
        titleHighlights: [],
        snippetHighlights: [],
        updatedAt: "2026-12-10T11:00:00Z",
        score: 1,
      }).success,
    ).toBe(false);
    expect(
      SearchHit.safeParse({
        id: "bad-2",
        kind: "personal_message",
        scope: "personal",
        title: "a",
        snippet: "b",
        titleHighlights: [{ start: -1, end: 2 }],
        snippetHighlights: [],
        updatedAt: "2026-12-10T11:00:00Z",
        score: 1,
      }).success,
    ).toBe(false);
    expect(
      SearchHit.safeParse({
        id: "bad-3",
        kind: "personal_message",
        scope: "personal",
        title: "a",
        snippet: "b",
        titleHighlights: [],
        snippetHighlights: [],
        updatedAt: "2026-12-10T11:00:00Z",
        score: Number.NaN,
      }).success,
    ).toBe(false);
  });

  it("выполняет кросс-полевую проверку scope для search.context", () => {
    expect(
      SearchContextInput.parse({
        scope: "personal",
        conversationId: "conv-1",
        messageId: "m-42",
        radius: 25,
      }),
    ).toEqual({ scope: "personal", conversationId: "conv-1", messageId: "m-42", radius: 25 });

    expect(
      SearchContextFrame.parse({
        type: "search.context",
        requestId: "s-3",
        scope: "space",
        spaceId: "spc_01",
        threadId: "thr_1",
        messageId: "m-99",
        seq: 1200,
        radius: 10,
      }),
    ).toMatchObject({ scope: "space", spaceId: "spc_01", threadId: "thr_1", seq: 1200 });

    // Personal scope without conversationId or with spaceId/threadId
    expect(SearchContextInput.safeParse({ scope: "personal", messageId: "m-1" }).success).toBe(false);
    expect(SearchContextInput.safeParse({ scope: "personal", conversationId: "c-1", spaceId: "spc_01", messageId: "m-1" }).success).toBe(false);
    expect(SearchContextInput.safeParse({ scope: "personal", conversationId: "c-1", threadId: "thr_1", messageId: "m-1" }).success).toBe(false);

    // Space scope without spaceId/threadId or with conversationId
    expect(SearchContextInput.safeParse({ scope: "space", spaceId: "spc_01", messageId: "m-1" }).success).toBe(false);
    expect(SearchContextInput.safeParse({ scope: "space", threadId: "thr_1", messageId: "m-1" }).success).toBe(false);
    expect(
      SearchContextInput.safeParse({ scope: "space", spaceId: "spc_01", threadId: "thr_1", conversationId: "c-1", messageId: "m-1" }).success,
    ).toBe(false);

    // Radius bounds & extra keys
    expect(SearchContextInput.safeParse({ scope: "personal", conversationId: "c-1", messageId: "m-1", radius: 0 }).success).toBe(false);
    expect(SearchContextInput.safeParse({ scope: "personal", conversationId: "c-1", messageId: "m-1", radius: 101 }).success).toBe(false);
    expect(SearchContextInput.safeParse({ scope: "personal", conversationId: "c-1", messageId: "m-1", extra: 1 }).success).toBe(false);
  });

  it("валидирует search.context.result и отклоняет некорректные кадры", () => {
    const res = SearchContextReply.parse({
      type: "search.context.result",
      requestId: "s-4",
      scope: "space",
      spaceId: "spc_01",
      threadId: "thr_1",
      focusMessageId: "m-10",
      messages: [
        { role: "user", id: "m-9", text: "До", seq: 9, ts: "2026-12-01T10:00:00Z" },
        { role: "assistant", id: "m-10", text: "Цель", seq: 10, ts: "2026-12-01T10:01:00Z" },
      ],
      hasOlder: true,
      hasNewer: false,
    });
    expect(res.messages).toHaveLength(2);
    expect(res.messages[1]?.seq).toBe(10);

    expect(
      SearchContextReply.safeParse({
        type: "search.context.result",
        requestId: "s-4",
        scope: "personal",
        focusMessageId: "",
        messages: [],
        hasOlder: false,
        hasNewer: false,
      }).success,
    ).toBe(false);
  });

  it("определяет раздел файла по префиксу пути", () => {
    expect(inferSearchFileSection("inbox/a.pdf")).toBe("inbox/");
    expect(inferSearchFileSection("docs/spec.md")).toBe("docs/");
    expect(inferSearchFileSection("artifacts/r/deck.html")).toBe("artifacts/");
    expect(inferSearchFileSection("other/file.txt")).toBeUndefined();
    expect(inferSearchFileSection(undefined)).toBeUndefined();
  });
});
