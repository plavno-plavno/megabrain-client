import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClientCore, type Platform } from "../../src/main/core.js";
import { Conversations } from "../../src/main/conversations.js";
import { fileCursorStore } from "../../src/main/gateway/cursor-store.js";
import { WorkspaceSearch } from "../../src/main/search.js";
import { CortexApi } from "../../src/main/session/cortex-api.js";
import { OidcLogin } from "../../src/main/session/oidc.js";
import { memorySecretStore } from "../../src/main/session/secret-store.js";
import { SessionManager } from "../../src/main/session/session-manager.js";
import type { SearchHit } from "../../src/shared/search.js";
import type { UiEvent } from "../../src/shared/ui.js";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";

const until = async (f: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout waiting for condition");
    await new Promise((r) => setTimeout(r, 15));
  }
};

function readAllProfileFiles(dir: string): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else out.push({ path: full, content: readFileSync(full, "utf8") });
    }
  };
  walk(dir);
  return out;
}

const SAMPLE_HITS: readonly SearchHit[] = [
  {
    id: "hit-chat-1",
    kind: "personal_message",
    scope: "personal",
    conversationId: "conv-1",
    conversationTitle: "Личный чат",
    messageId: "m-101",
    title: "Личный чат",
    snippet: "Секретная фраза КВАРЦ-991 для поиска в чате",
    titleHighlights: [],
    snippetHighlights: [{ start: 16, end: 25 }],
    updatedAt: "2026-12-10T10:00:00Z",
    score: 0.99,
  },
  {
    id: "hit-thread-1",
    kind: "thread_message",
    scope: "space",
    spaceId: "spc_01",
    spaceTitle: "Команда Альфа",
    threadId: "thr_1",
    threadTitle: "Релиз Q4",
    messageId: "m-202",
    seq: 42,
    title: "Релиз Q4",
    snippet: "Секретная фраза КВАРЦ-991 в треде пространства",
    titleHighlights: [],
    snippetHighlights: [{ start: 16, end: 25 }],
    updatedAt: "2026-12-10T11:00:00Z",
    score: 0.95,
  },
  {
    id: "hit-file-1",
    kind: "file",
    scope: "space",
    spaceId: "spc_01",
    spaceTitle: "Команда Альфа",
    filePath: "docs/quartz-spec.md",
    section: "docs/",
    mediaType: "text/markdown",
    title: "КВАРЦ-991 спецификация",
    snippet: "Документ с упоминанием КВАРЦ-991",
    titleHighlights: [{ start: 0, end: 9 }],
    snippetHighlights: [{ start: 23, end: 32 }],
    updatedAt: "2026-12-10T12:00:00Z",
    score: 0.9,
  },
];

describe("Интеграция: WorkspaceSearch поверх GatewayConnection и ClientCore (2.3)", () => {
  let cortex: MockCortex;
  let gw: MockGateway;
  let core: ClientCore;
  let search: WorkspaceSearch;
  let conversations: Conversations;
  let session: SessionManager;
  let events: UiEvent[];
  let profileDir: string;

  beforeEach(async () => {
    profileDir = mkdtempSync(join(tmpdir(), "mb-search-int-"));
    cortex = await startMockCortex();
    gw = await startMockGateway();
    cortex.onSession = (token, s) => gw.addToken(token, s);
    events = [];

    const secrets = memorySecretStore();
    const oidc: OidcLogin = new OidcLogin({
      cortexUrl: cortex.url,
      timeoutMs: 1000,
      openBrowser: async (url) => void oidc.deliver((await fetch(url, { redirect: "manual" })).headers.get("location") as string),
    });
    session = new SessionManager({
      secrets,
      deviceIds: secrets,
      cortex: new CortexApi(cortex.url),
      oidc,
      device: { name: "SearchInt", platform: "linux" },
    });
    const platform: Platform = {
      notify: () => undefined,
      isFocused: () => true,
      emit: (e) => void events.push(e),
      showApproval: () => undefined,
      closeApproval: () => undefined,
    };

    search = new WorkspaceSearch({ send: (m) => core.sendRequest(m), timeoutMs: 2_000 });
    conversations = new Conversations({ send: (m) => core.sendRequest(m), onSwitched: () => undefined, timeoutMs: 2_000 });

    core = new ClientCore({
      gatewayUrl: gw.url,
      gatewayCa: gw.ca,
      session,
      cursorFor: (a) => fileCursorStore(join(profileDir, `cursor-${Buffer.from(`${a.tenant}:${a.userId}`).toString("base64url")}`)),
      platform,
      roots: { announced: () => [] },
      device: { handle: () => undefined, abortAll: () => undefined },
      conversations,
      search,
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
    rmSync(profileDir, { recursive: true, force: true });
  });

  it("выполняет search.query с фильтрацией, пагинацией и search.context + conflict на conversations.switch", async () => {
    gw.configureSearch({
      hits: SAMPLE_HITS,
      contexts: [
        {
          scope: "personal",
          conversationId: "conv-1",
          focusMessageId: "m-101",
          messages: [
            { role: "user", id: "m-100", text: "Контекст до" },
            { role: "assistant", id: "m-101", text: "Целевой фрагмент" },
          ],
          hasOlder: true,
          hasNewer: false,
        },
        {
          scope: "space",
          spaceId: "spc_01",
          threadId: "thr_1",
          focusMessageId: "m-202",
          messages: [{ role: "user", id: "m-202", text: "Сообщение в треде", seq: 42 }],
          hasOlder: false,
          hasNewer: true,
        },
      ],
    });
    gw.configureConversations({
      currentId: "conv-current",
      conversations: [
        { id: "conv-current", title: "Активный", updatedAt: "2026-12-10T10:00:00Z", messageCount: 1, messages: [] },
        { id: "conv-1", title: "Личный чат", updatedAt: "2026-12-10T09:00:00Z", messageCount: 2, messages: [] },
      ],
      switchConflict: true,
    });

    // Page 1 (limit=2, offset=0)
    const page1 = await search.query({ query: "КВАРЦ-991", limit: 2, offset: 0 });
    expect(page1.hits).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.totalByCategory).toEqual({ spaces: 0, chats: 1, threads: 1, files: 1 });

    // Page 2 (limit=2, offset=2)
    const page2 = await search.query({ query: "КВАРЦ-991", limit: 2, offset: 2 });
    expect(page2.hits).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.hits[0]?.id).toBe("hit-file-1");

    // Space + types filter
    const filtered = await search.query({ query: "КВАРЦ-991", spaceId: "spc_01", types: ["file"] });
    expect(filtered.hits).toHaveLength(1);
    expect(filtered.hits[0]?.kind).toBe("file");

    // conversations.switch returns conflict -> fallback to search.context succeeds
    await expect(conversations.switchTo("conv-1")).rejects.toMatchObject({ code: "conflict" });
    const personalCtx = await search.context({ scope: "personal", conversationId: "conv-1", messageId: "m-101" });
    expect(personalCtx.focusMessageId).toBe("m-101");
    expect(personalCtx.messages).toHaveLength(2);
    expect(personalCtx.hasOlder).toBe(true);

    // Space search.context
    const spaceCtx = await search.context({ scope: "space", spaceId: "spc_01", threadId: "thr_1", messageId: "m-202", seq: 42 });
    expect(spaceCtx.focusMessageId).toBe("m-202");
    expect(spaceCtx.hasNewer).toBe(true);

    // Server error with ref correlates cleanly
    gw.configureSearch({ error: { code: "forbidden", message: "space revoked" } });
    await expect(search.query({ query: "КВАРЦ-991" })).rejects.toMatchObject({ code: "forbidden", message: "space revoked" });
  });

  it("workspace-search-ui: Отмена активных поисковых запросов при разрыве связи или выходе", async () => {
    // Hold responses long enough to drop connection / logout mid-flight
    gw.configureSearch({ hits: SAMPLE_HITS, delayMs: 5_000 });

    const pendingOnDrop = search.query({ query: "КВАРЦ-991" });
    await gw.waitForRaw("search.query");
    expect(search.pendingCount).toBe(1);

    await gw.stop();
    await expect(pendingOnDrop).rejects.toMatchObject({ code: "unavailable" });
    expect(search.pendingCount).toBe(0);

    // While offline, requests immediately fail with code "offline"
    await until(() => core.status().connection !== "online");
    await expect(search.query({ query: "КВАРЦ-991" })).rejects.toMatchObject({ code: "offline" });
    await expect(search.context({ scope: "personal", conversationId: "conv-1", messageId: "m-101" })).rejects.toMatchObject({
      code: "offline",
    });

    // Reconnect and verify logout aborts in-flight requests
    await gw.start();
    await until(() => core.status().connection === "online");

    const pendingOnLogout = search.context({ scope: "personal", conversationId: "conv-1", messageId: "m-101" });
    await gw.waitForRaw("search.context");
    expect(search.pendingCount).toBe(1);

    await core.logout();
    await expect(pendingOnLogout).rejects.toMatchObject({ code: "unavailable" });
    expect(search.pendingCount).toBe(0);
    await expect(search.query({ query: "КВАРЦ-991" })).rejects.toMatchObject({ code: "offline" });
  });

  it("workspace-search-ui: Отсутствие записи содержимого поисковой выдачи в файлы профиля", async () => {
    const querySentinel = "SENTINEL_QUERY_88421";
    const snippetSentinel = "SENTINEL_SNIPPET_BODY_77319";
    const contextSentinel = "SENTINEL_HISTORICAL_MSG_55102";

    gw.configureSearch({
      hits: [
        {
          id: "h-sentinel",
          kind: "personal_message",
          scope: "personal",
          conversationId: "conv-s",
          messageId: "m-s1",
          title: `Заголовок ${querySentinel}`,
          snippet: snippetSentinel,
          titleHighlights: [{ start: 10, end: 30 }],
          snippetHighlights: [{ start: 0, end: 16 }],
          updatedAt: "2026-12-10T10:00:00Z",
          score: 1,
        },
      ],
      contexts: [
        {
          scope: "personal",
          conversationId: "conv-s",
          focusMessageId: "m-s1",
          messages: [{ role: "assistant", id: "m-s1", text: contextSentinel }],
          hasOlder: false,
          hasNewer: false,
        },
      ],
    });

    const r = await search.query({ query: querySentinel });
    expect(r.hits[0]?.snippet).toBe(snippetSentinel);
    const ctx = await search.context({ scope: "personal", conversationId: "conv-s", messageId: "m-s1" });
    expect(ctx.messages[0]?.text).toBe(contextSentinel);

    // Ensure profile directory contains zero occurrences of search queries, snippets, or context messages
    const files = readAllProfileFiles(profileDir);
    for (const f of files) {
      expect(f.content).not.toContain(querySentinel);
      expect(f.content).not.toContain(snippetSentinel);
      expect(f.content).not.toContain(contextSentinel);
    }
  });
});
