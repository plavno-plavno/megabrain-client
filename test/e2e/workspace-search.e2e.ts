import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { SearchHit } from "../../src/shared/search.js";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const FIXTURES_DIR = new URL("../fixtures/pages/", import.meta.url);
const deckBytes = readFileSync(new URL("deck.html", FIXTURES_DIR));
const reportBytes = readFileSync(new URL("deck.report.json", FIXTURES_DIR));

const QUERY_SENTINEL = "КВАРЦ_СЕКРЕТ_771";
const SNIPPET_SENTINEL = "Уникальный сниппет КВАРЦ_СЕКРЕТ_771 без кэша";
const HISTORY_SENTINEL = "Историческая запись КВАРЦ_СЕКРЕТ_771 старше 1000";

const CONTRACT_MD = Buffer.from(
  `# Договор Ромашка\n\nОсновное условие ${QUERY_SENTINEL} и поставка Ромашка в Q4.\n`,
  "utf8",
);

const fixturesByPath = new Map<string, { body: Buffer; contentType: string }>([
  ["docs/contract.md", { body: CONTRACT_MD, contentType: "text/markdown; charset=utf-8" }],
  ["artifacts/page-builder/r1/deck.html", { body: deckBytes, contentType: "text/html; charset=utf-8" }],
  ["artifacts/page-builder/r1/deck.report.json", { body: reportBytes, contentType: "application/json; charset=utf-8" }],
]);

const SPACE_ID = "spc_alpha";
const THREAD_ID = "thr_q4";
const USER = "user:42";

const SEARCH_HITS: readonly SearchHit[] = [
  {
    id: "hit-xss",
    kind: "personal_message",
    scope: "personal",
    conversationId: "conv-recent",
    conversationTitle: "Чат Ромашка",
    messageId: "pm-recent-2",
    title: '<img src=x onerror="window.__xss=1"> Чат Ромашка',
    snippet: `<script>window.__xss=2</script> ${SNIPPET_SENTINEL}`,
    titleHighlights: [{ start: 37, end: 48 }],
    snippetHighlights: [{ start: 32, end: 68 }],
    updatedAt: "2026-12-10T10:00:00Z",
    score: 1.0,
  },
  {
    id: "hit-old-pm",
    kind: "personal_message",
    scope: "personal",
    conversationId: "conv-long",
    conversationTitle: "Старый чат",
    messageId: "pm-ancient-7",
    seq: 7,
    title: "Старый чат КВАРЦ_СЕКРЕТ_771",
    snippet: HISTORY_SENTINEL,
    titleHighlights: [{ start: 11, end: 27 }],
    snippetHighlights: [{ start: 20, end: 36 }],
    updatedAt: "2026-01-15T09:00:00Z",
    score: 0.95,
  },
  {
    id: "hit-conflict-pm",
    kind: "personal_message",
    scope: "personal",
    conversationId: "conv-busy",
    conversationTitle: "Занятый чат",
    messageId: "pm-busy-9",
    title: "Занятый чат Ромашка",
    snippet: "Сообщение из другого чата при занятом агенте",
    titleHighlights: [{ start: 12, end: 19 }],
    snippetHighlights: [],
    updatedAt: "2026-11-10T09:00:00Z",
    score: 0.9,
  },
  {
    id: "hit-thread-msg",
    kind: "thread_message",
    scope: "space",
    spaceId: SPACE_ID,
    spaceTitle: "Команда Альфа",
    threadId: THREAD_ID,
    threadTitle: "Запуск Q4",
    messageId: "tm-focus-2",
    seq: 2,
    title: "Запуск Q4",
    snippet: `Обсуждение Ромашка и ${QUERY_SENTINEL} в треде`,
    titleHighlights: [],
    snippetHighlights: [{ start: 11, end: 18 }],
    updatedAt: "2026-12-10T11:00:00Z",
    score: 0.92,
  },
  {
    id: "hit-personal-md",
    kind: "file",
    scope: "personal",
    filePath: "docs/contract.md",
    section: "docs/",
    mediaType: "text/markdown",
    title: "Договор Ромашка",
    snippet: `Условие ${QUERY_SENTINEL} в договоре Ромашка`,
    titleHighlights: [{ start: 8, end: 15 }],
    snippetHighlights: [{ start: 8, end: 24 }],
    updatedAt: "2026-12-10T12:00:00Z",
    score: 0.88,
  },
  {
    id: "hit-space-html",
    kind: "file",
    scope: "space",
    spaceId: SPACE_ID,
    spaceTitle: "Команда Альфа",
    filePath: "artifacts/page-builder/r1/deck.html",
    section: "artifacts/",
    mediaType: "text/html",
    reportPath: "artifacts/page-builder/r1/deck.report.json",
    title: "Презентация Ромашка Q4",
    snippet: `Интерактивная презентация ${QUERY_SENTINEL}`,
    titleHighlights: [{ start: 12, end: 19 }],
    snippetHighlights: [{ start: 26, end: 42 }],
    updatedAt: "2026-12-10T13:00:00Z",
    score: 0.85,
  },
];

let gw: MockGateway;
let cortex: MockCortex;
let fileServer: Server;
let fileServerUrl: string;
let t: LaunchedApp;
let caFile: string;

interface DebugPreview {
  previewId: string;
  state: string;
  visible: boolean;
}

async function getPreviewDebug(): Promise<DebugPreview | null> {
  return t.app.evaluate(() => {
    const mb = (
      globalThis as {
        __mb?: {
          pagePreview?: {
            getActiveDebugInfo(): { previewId: string; state: string; visible: boolean } | undefined;
          };
        };
      }
    ).__mb;
    const info = mb?.pagePreview?.getActiveDebugInfo();
    if (!info) return null;
    return { previewId: info.previewId, state: info.state, visible: info.visible };
  });
}

async function sendCtrlKToPreview(): Promise<void> {
  await t.app.evaluate(() => {
    const mb = (
      globalThis as {
        __mb?: {
          pagePreview?: {
            getActiveDebugInfo():
              | {
                  webContents: {
                    focus(): void;
                    sendInputEvent(e: {
                      type: "keyDown" | "keyUp";
                      keyCode: string;
                      modifiers?: string[];
                    }): void;
                  };
                }
              | undefined;
          };
        };
      }
    ).__mb;
    const wc = mb?.pagePreview?.getActiveDebugInfo()?.webContents;
    if (!wc) throw new Error("no active preview webContents");
    wc.focus();
    wc.sendInputEvent({ type: "keyDown", keyCode: "k", modifiers: ["control"] });
    wc.sendInputEvent({ type: "keyUp", keyCode: "k", modifiers: ["control"] });
  });
}

function collectTextFiles(dir: string): { path: string; content: string }[] {
  const out: { path: string; content: string }[] = [];
  const skip = new Set(["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "Crashpad"]);
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      if (skip.has(entry)) continue;
      const full = join(d, entry);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full);
      else if (st.size <= 2 * 1024 * 1024) {
        try {
          out.push({ path: full, content: readFileSync(full, "utf8") });
        } catch {
          // ignore unreadable/locked Chromium files
        }
      }
    }
  };
  walk(dir);
  return out;
}

test.beforeAll(async () => {
  fileServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const targetPath = url.searchParams.get("path") ?? "";
    const entry = fixturesByPath.get(targetPath);
    if (!entry) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": entry.contentType }).end(entry.body);
  });
  await new Promise<void>((r) => fileServer.listen(0, "127.0.0.1", r));
  fileServerUrl = `http://127.0.0.1:${(fileServer.address() as AddressInfo).port}`;

  gw = await startMockGateway();
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  cortex.spaces.set(SPACE_ID, {
    id: SPACE_ID,
    slug: "alpha",
    title: "Команда Альфа",
    description: "Совместный проект",
    status: "active",
    members: [{ userId: USER, name: "Анна", email: "anna@acme.test", role: "owner" }],
    agents: [{ agentId: "sales-report", title: "Аналитик", status: "active" }],
    connections: [],
  });

  gw.configureSearch({
    hits: SEARCH_HITS,
    contexts: [
      {
        scope: "personal",
        conversationId: "conv-long",
        focusMessageId: "pm-ancient-7",
        messages: [
          { role: "user", id: "pm-ancient-6", text: "Вопрос из прошлого" },
          { role: "assistant", id: "pm-ancient-7", text: HISTORY_SENTINEL },
        ],
        hasOlder: true,
        hasNewer: true,
      },
      {
        scope: "personal",
        conversationId: "conv-busy",
        focusMessageId: "pm-busy-9",
        messages: [{ role: "assistant", id: "pm-busy-9", text: "Сообщение из другого чата при занятом агенте" }],
        hasOlder: false,
        hasNewer: false,
      },
    ],
  });

  gw.configureConversations({
    currentId: "conv-recent",
    switchConflict: (cid) => cid === "conv-busy",
    conversations: [
      {
        id: "conv-recent",
        title: "Чат Ромашка",
        updatedAt: "2026-12-10T10:00:00Z",
        messageCount: 3,
        messages: [
          { role: "user", id: "pm-recent-1", text: "Привет" },
          { role: "assistant", id: "pm-recent-2", text: "Ответ по договору Ромашка" },
          { role: "user", id: "pm-recent-3", text: "Спасибо" },
        ],
      },
      {
        id: "conv-long",
        title: "Старый чат",
        updatedAt: "2026-12-10T09:00:00Z",
        messageCount: 1500,
        messages: [{ role: "user", id: "pm-recent-1500", text: "Только последние сообщения" }],
      },
      {
        id: "conv-busy",
        title: "Занятый чат",
        updatedAt: "2026-11-10T09:00:00Z",
        messageCount: 5,
        messages: [],
      },
    ],
  });

  // Pre-seed thread messages so space.subscribe replays them immediately.
  gw.publishThread(SPACE_ID, THREAD_ID, {
    type: "thread.message",
    messageId: "tm-focus-1",
    seq: 1,
    author: { kind: "user", id: USER, name: "Анна", role: "owner" },
    text: "Стартуем Q4",
    ts: "2026-12-10T10:55:00Z",
  });
  gw.publishThread(SPACE_ID, THREAD_ID, {
    type: "thread.message",
    messageId: "tm-focus-2",
    seq: 2,
    author: { kind: "user", id: USER, name: "Анна", role: "owner" },
    text: `Обсуждение Ромашка и ${QUERY_SENTINEL} в треде`,
    ts: "2026-12-10T11:00:00Z",
  });
  gw.publishThread(SPACE_ID, THREAD_ID, {
    type: "thread.message",
    messageId: "tm-notif-3",
    seq: 3,
    author: { kind: "user", id: "user:99", name: "Иван", role: "editor" },
    text: "Сообщение из системного уведомления",
    ts: "2026-12-10T11:05:00Z",
  });

  gw.onRawMessage = (_sender, m, reply) => {
    if (m.type === "threads.list" && m.spaceId === SPACE_ID) {
      reply({
        type: "threads.listing",
        requestId: m.requestId,
        spaceId: SPACE_ID,
        threads: [{ id: THREAD_ID, spaceId: SPACE_ID, title: "Запуск Q4", updatedAt: "2026-12-10T11:05:00Z", messageCount: 3 }],
      });
      return;
    }
    if (m.type === "spaces.unread.sync") {
      reply({ type: "spaces.unread.snapshot", requestId: m.requestId, spaces: [] });
      return;
    }
    if (m.type === "files.list") {
      const prefix = typeof m.prefix === "string" ? m.prefix : "";
      const isSpace = m.spaceId === SPACE_ID;
      const all = isSpace
        ? [
            {
              path: "artifacts/page-builder/r1/deck.html",
              size: deckBytes.byteLength,
              mediaType: "text/html",
              createdAt: "2026-12-10T13:00:00Z",
              author: { user: USER, agent: "page-builder" },
            },
            {
              path: "artifacts/page-builder/r1/deck.report.json",
              size: reportBytes.byteLength,
              mediaType: "application/json",
              createdAt: "2026-12-10T13:00:01Z",
              author: { user: USER, agent: "page-builder" },
            },
          ]
        : [
            {
              path: "docs/contract.md",
              size: CONTRACT_MD.byteLength,
              mediaType: "text/markdown",
              createdAt: "2026-12-10T12:00:00Z",
              author: { user: USER },
            },
          ];
      reply({
        type: "files.listing",
        requestId: m.requestId,
        files: prefix ? all.filter((f) => f.path.startsWith(prefix)) : all,
      });
      return;
    }
    if (m.type === "files.download" && typeof m.path === "string") {
      reply({
        type: "files.download.ready",
        requestId: m.requestId,
        url: `${fileServerUrl}/download?path=${encodeURIComponent(m.path)}`,
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    }
  };

  const dir = mkdtempSync(join(tmpdir(), "mb-search-ca-"));
  caFile = join(dir, "ca.pem");
  writeFileSync(caFile, gw.ca);

  t = await launchApp({
    MB_CORTEX_URL: cortex.url,
    MB_GATEWAY_URL: gw.url,
    MB_GATEWAY_CA_FILE: caFile,
    MB_E2E_BROWSER: "follow",
  });

  await expect(t.page.getByTestId("login")).toBeVisible();
  await t.page.getByTestId("login-button").click();
  await expect(t.page.getByTestId("connection")).toHaveAttribute("data-state", "online", { timeout: 15_000 });
  await gw.waitFor("stream.resume");
});

test.afterAll(async () => {
  await t?.app.close();
  await gw?.close();
  await cortex?.close();
  await new Promise<void>((r) => fileServer?.close(() => r()));
});

test("Electron 45.7.0: Cmd/Ctrl+K, кнопка сайдбара, XSS-безопасность сниппетов и строгая CSP", async () => {
  expect(await t.app.evaluate(() => process.versions.electron)).toBe("45.7.0");

  // Open via sidebar search button
  await expect(t.page.getByTestId("nav-search-shortcut")).toBeVisible();
  await t.page.getByTestId("nav-search").click();
  const dialog = t.page.getByTestId("workspace-search-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("role", "dialog");
  await expect(dialog).toHaveAttribute("aria-modal", "true");

  const input = t.page.getByTestId("workspace-search-input");
  await expect(input).toBeFocused();
  await input.fill(QUERY_SENTINEL);

  // Verify XSS-laden title & snippet render safely as plain text with <mark> highlights and zero execution
  const xssHit = dialog.locator('[data-hit-id="hit-xss"]');
  await expect(xssHit).toBeVisible();
  expect(await dialog.locator("img").count()).toBe(0);
  expect(await dialog.locator("script").count()).toBe(0);
  expect(await dialog.locator("mark").count()).toBeGreaterThan(0);
  expect(await t.page.evaluate(() => (window as { __xss?: unknown }).__xss)).toBeUndefined();

  // Verify strict app://ui CSP remains intact (no unsafe-inline, frame-src 'none')
  const cspHeader = await t.page.evaluate(async () => {
    const res = await fetch(window.location.href);
    return res.headers.get("content-security-policy") ?? "";
  });
  expect(cspHeader).toContain("default-src 'none'");
  expect(cspHeader).toContain("frame-src 'none'");
  expect(cspHeader).not.toContain("unsafe-inline");

  await t.page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("переход к личному сообщению и историческому контексту (> 1000 сообщений и conflict)", async () => {
  // 1. Recent personal message -> switches conversation and highlights [data-message-id]
  await t.page.keyboard.press("Control+k");
  const input = t.page.getByTestId("workspace-search-input");
  await expect(input).toBeVisible();
  await input.fill("Ромашка");
  await t.page.locator('[data-hit-id="hit-xss"]').click();
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeHidden();

  const focusedLive = t.page.locator('[data-message-id="pm-recent-2"]');
  await expect(focusedLive).toBeVisible();
  await expect(focusedLive).toHaveAttribute("data-search-highlighted", "true");

  // 2. Old personal message (> 1000 window) -> opens historical context banner & returns cleanly
  await t.page.keyboard.press("Control+k");
  await t.page.getByTestId("workspace-search-input").fill(QUERY_SENTINEL);
  await t.page.locator('[data-hit-id="hit-old-pm"]').click();
  await expect(t.page.getByTestId("historical-context-banner")).toHaveAttribute("data-reason", "old");
  await expect(t.page.locator('[data-message-id="pm-ancient-7"]')).toHaveAttribute("data-search-highlighted", "true");
  await t.page.getByTestId("historical-context-return").click();
  await expect(t.page.getByTestId("historical-context-banner")).toBeHidden();

  // 3. Busy harness (conversations.switch -> conflict) -> opens historical context without losing live dialog
  await t.page.keyboard.press("Control+k");
  await t.page.getByTestId("workspace-search-input").fill("Занятый");
  await t.page.locator('[data-hit-id="hit-conflict-pm"]').click();
  await expect(t.page.getByTestId("historical-context-banner")).toHaveAttribute("data-reason", "conflict");
  await expect(t.page.locator('[data-message-id="pm-busy-9"]')).toBeVisible();
  await t.page.getByTestId("historical-context-return").click();
  await expect(t.page.getByTestId("historical-context-banner")).toBeHidden();
});

test("переход к треду, Ctrl+K без ctrl-agent-picker и фокусировка из системного уведомления", async () => {
  await t.page.keyboard.press("Control+k");
  await t.page.getByTestId("workspace-search-input").fill("Запуск Q4");
  await t.page.locator('[data-hit-id="hit-thread-msg"]').click();
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeHidden();

  await expect(t.page.getByTestId("space-workspace")).toHaveAttribute("data-space-id", SPACE_ID);
  const focusedThreadMsg = t.page.locator('[data-message-id="tm-focus-2"]');
  await expect(focusedThreadMsg).toBeVisible();
  await expect(focusedThreadMsg).toHaveAttribute("data-search-highlighted", "true");

  // Ctrl+K inside thread composer opens search palette without opening ctrl-agent-picker or enabling agent mode
  const threadInput = t.page.getByTestId("thread-input");
  await threadInput.click();
  await t.page.keyboard.press("Control+k");
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeVisible();
  await expect(t.page.getByTestId("ctrl-agent-picker")).toBeHidden();
  await expect(t.page.getByTestId("thread-composer-box")).toHaveAttribute("data-agent-mode", "false");
  await t.page.keyboard.press("Escape");
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeHidden();
  await expect(t.page.getByTestId("ctrl-agent-picker")).toBeHidden();

  // OS notification click (`navigate` with focusMessageId) focuses target message
  await t.app.evaluate(
    ({ BrowserWindow }, payload) => {
      const win = BrowserWindow.getAllWindows()[0];
      win?.webContents.send("ui.event", payload);
    },
    { kind: "navigate", spaceId: SPACE_ID, threadId: THREAD_ID, focusMessageId: "tm-notif-3" },
  );
  await expect(t.page.locator('[data-message-id="tm-notif-3"]')).toHaveAttribute("data-search-highlighted", "true");
});

test("60% сплит-панель файлов без модалок, Escape поверх Markdown, Cmd/Ctrl+K из HTML WebContentsView и нулевой дисковый кэш", async () => {
  // 1. Personal Markdown file -> palette closes immediately, opens in right 60% split pane with <mark> highlight
  await t.page.keyboard.press("Control+k");
  await t.page.getByTestId("workspace-search-input").fill("Ромашка");
  await t.page.locator('[data-hit-id="hit-personal-md"]').click();
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeHidden();
  await expect(t.page.getByTestId("space-section-docs")).toHaveAttribute("aria-selected", "true");

  const mdPane = t.page.getByTestId("file-preview-pane");
  await expect(mdPane).toBeVisible();
  await expect(t.page.getByTestId("space-files")).toBeVisible();
  expect(await t.page.locator('[role="dialog"]').count()).toBe(0);
  const mdClass = (await mdPane.getAttribute("class")) ?? "";
  expect(mdClass).toContain("w-[60%]");
  expect(mdClass).not.toContain("fixed");
  await expect(t.page.getByTestId("md-preview-content").locator('mark[data-search-match="true"]').first()).toBeVisible();

  // Escape over open Markdown preview closes ONLY the Search Palette, keeping the Markdown preview open
  await t.page.keyboard.press("Control+k");
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeVisible();
  await t.page.keyboard.press("Escape");
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeHidden();
  await expect(mdPane).toBeVisible();
  await t.page.getByTestId("md-preview-close").click();
  await expect(mdPane).toBeHidden();

  // 2. Space HTML artifact with paired .report.json -> right 60% split pane + isolated WebContentsView
  await t.page.keyboard.press("Control+k");
  await t.page.getByTestId("workspace-search-input").fill("Презентация");
  await t.page.locator('[data-hit-id="hit-space-html"]').click();
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeHidden();

  await expect(t.page.getByTestId("space-tab-files")).toHaveAttribute("aria-selected", "true");
  await expect(t.page.getByTestId("space-section-artifacts")).toHaveAttribute("aria-selected", "true");
  const htmlPane = t.page.getByTestId("file-preview-pane");
  await expect(htmlPane).toBeVisible();
  expect(await t.page.locator('[role="dialog"]').count()).toBe(0);
  await expect(t.page.getByTestId("html-status-badge")).toBeVisible();

  // Verify 60% split geometry and live WebContentsView readiness
  await expect.poll(async () => (await getPreviewDebug())?.state, { timeout: 10_000 }).toBe("ready");
  await expect.poll(async () => (await getPreviewDebug())?.visible, { timeout: 10_000 }).toBe(true);
  const splitBox = await t.page.getByTestId("space-files-split").boundingBox();
  const paneBox = await htmlPane.boundingBox();
  expect(splitBox && paneBox).toBeTruthy();
  if (splitBox && paneBox) {
    const ratio = paneBox.width / splitBox.width;
    expect(ratio).toBeGreaterThan(0.55);
    expect(ratio).toBeLessThan(0.65);
  }

  // 3. Ctrl+K from INSIDE focused HTML WebContentsView -> intercepted by main before-input-event,
  // opens Search Palette, and synchronously hides native WebContentsView; Escape restores visibility!
  await sendCtrlKToPreview();
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeVisible();
  await expect(t.page.getByTestId("workspace-search-input")).toBeFocused();
  await expect.poll(async () => (await getPreviewDebug())?.visible, { timeout: 5_000 }).toBe(false);

  await t.page.keyboard.press("Escape");
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeHidden();
  await expect.poll(async () => (await getPreviewDebug())?.visible, { timeout: 5_000 }).toBe(true);

  // 4. Zero on-disk persistence of search queries, snippets, or historical messages in userData profile
  const profileFiles = collectTextFiles(t.userData);
  for (const f of profileFiles) {
    expect(f.content, `leaked query sentinel in ${f.path}`).not.toContain(QUERY_SENTINEL);
    expect(f.content, `leaked snippet sentinel in ${f.path}`).not.toContain(SNIPPET_SENTINEL);
    expect(f.content, `leaked history sentinel in ${f.path}`).not.toContain(HISTORY_SENTINEL);
  }
});
