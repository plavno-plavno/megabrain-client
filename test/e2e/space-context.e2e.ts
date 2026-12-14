import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const USER = "user:42";
const SPACE_ID = "spc_ctx_1";
const THREAD_ID = "thr_pricing";

let gw: MockGateway;
let cortex: MockCortex;
let t: LaunchedApp;
let caFile: string;
const cspViolations: string[] = [];
const uploadRequests: Record<string, unknown>[] = [];

test.beforeAll(async () => {
  gw = await startMockGateway();
  await gw.configureFiles({ enabled: true });
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  cortex.spaces.set(SPACE_ID, {
    id: SPACE_ID,
    slug: "pricing-team",
    title: "Отдел продаж",
    description: "Регламенты и согласования скидок",
    status: "active",
    members: [{ userId: USER, name: "Анна", email: "anna@acme.test", role: "editor" }],
    agents: [{ agentId: "sales-report", title: "Аналитик", status: "active" }],
    connections: [],
  });

  // Seed code file for code citation anchor test
  const codeLines = Array.from({ length: 60 }, (_, i) => `export const rule_${i + 1} = ${i + 1};`).join("\n");
  gw.putFile("docs/pricing.ts", codeLines, { spaceId: SPACE_ID, mediaType: "text/plain" });
  gw.putFile("docs/reglament.pdf", "%PDF-1.4\n", { spaceId: SPACE_ID, mediaType: "application/pdf" });

  gw.publishThread(SPACE_ID, THREAD_ID, {
    type: "assistant.message",
    responseId: "resp-cit-1",
    author: { kind: "agent", id: "harness", name: "Оркестратор" },
    text: "Скидка 7% требует обязательного согласования [1], а лимит закреплён в коде [2]. Неизвестный маркер [99] остаётся текстом.",
    citations: [
      {
        index: 1,
        citationId: "cit-pdf-4",
        sourceId: "docs/reglament.pdf",
        scope: `shared:${SPACE_ID}`,
        spaceId: SPACE_ID,
        filePath: "docs/reglament.pdf",
        title: "reglament.pdf",
        sectionPath: "Раздел 4",
        snippet: "Скидка свыше 5% требует акцепт CFO.",
        anchor: { kind: "pdf", page: 4, quote: "акцепт CFO" },
      },
      {
        index: 2,
        citationId: "cit-code-42",
        sourceId: "docs/pricing.ts",
        scope: `shared:${SPACE_ID}`,
        spaceId: SPACE_ID,
        filePath: "docs/pricing.ts",
        title: "pricing.ts",
        snippet: "export const rule_42 = 42;",
        anchor: { kind: "code", lineStart: 42 },
      },
    ],
  });

  gw.onRawMessage = (_sender, m, reply) => {
    if (m.type === "threads.list") {
      reply({
        type: "threads.listing",
        requestId: m.requestId,
        spaceId: m.spaceId,
        threads: [{ id: THREAD_ID, spaceId: m.spaceId, title: "Ценообразование", updatedAt: "2026-12-12T10:00:00Z", messageCount: 1 }],
      });
      return;
    }
    if (m.type === "spaces.unread.sync") {
      reply({ type: "spaces.unread.snapshot", requestId: m.requestId, spaces: [] });
      return;
    }
    if (m.type === "context.blocks") {
      reply({
        type: "context.blocks.result",
        requestId: m.requestId,
        path: m.path,
        mediaType: "application/pdf",
        totalPages: 5,
        blocks: [
          { blockIndex: 0, parentId: "p1", sectionPath: "Page 1", text: "Общие положения регламента.", anchor: { kind: "pdf", page: 1 } },
          { blockIndex: 1, parentId: "p2", sectionPath: "Page 2", text: "Базовые ставки скидок.", anchor: { kind: "pdf", page: 2 } },
          { blockIndex: 2, parentId: "p3", sectionPath: "Page 3", text: "Роль руководителя отдела.", anchor: { kind: "pdf", page: 3 } },
          {
            blockIndex: 3,
            parentId: "p4",
            sectionPath: "Page 4",
            text: "Пункт 4.2: скидка свыше 5% требует обязательный акцепт CFO перед отправкой КП.",
            anchor: { kind: "pdf", page: 4 },
          },
          { blockIndex: 4, parentId: "p5", sectionPath: "Page 5", text: "Приложения и контакты.", anchor: { kind: "pdf", page: 5 } },
        ],
      });
      return;
    }
    if (m.type === "files.upload") {
      uploadRequests.push(m);
      reply({
        type: "files.upload.ready",
        requestId: m.requestId,
        uploadId: "up-ctx-1",
        url: "http://127.0.0.1:9/noop",
        targetPath: `inbox/${String(m.name ?? "file.txt")}`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        maxBytes: 10 * 1024 * 1024,
      });
      return;
    }
  };

  caFile = join(mkdtempSync(join(tmpdir(), "mb-ctx-ca-")), "ca.pem");
  writeFileSync(caFile, gw.ca);

  t = await launchApp({
    MB_CORTEX_URL: cortex.url,
    MB_GATEWAY_URL: gw.url,
    MB_GATEWAY_CA_FILE: caFile,
    MB_E2E_BROWSER: "follow",
  });

  t.page.on("console", (msg) => {
    const text = msg.text();
    if (/Content Security Policy|Refused to apply inline style/i.test(text)) {
      cspViolations.push(text);
    }
  });
  await t.page.evaluate(() => {
    (window as unknown as { __cspViolations: string[] }).__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (ev) => {
      (window as unknown as { __cspViolations: string[] }).__cspViolations.push(
        `${ev.violatedDirective}: ${ev.blockedURI} (${ev.sourceFile}:${ev.lineNumber}:${ev.columnNumber} ${ev.sample})`,
      );
    });
  });

  await t.page.getByTestId("login-button").click();
  await expect(t.page.getByTestId("connection")).toHaveAttribute("data-state", "online", { timeout: 15_000 });
});

test.afterAll(async () => {
  await t?.app.close();
  await gw?.close();
  await cortex?.close();
});

test("space-context-ui: цитата [1] открывает 60% сплит-панель PDF на стр. 4 без dialog и CSP-ошибок, чат слева интерактивен", async () => {
  const spaceNav = t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_ID}"]`);
  await expect(spaceNav).toBeVisible({ timeout: 10_000 });
  await spaceNav.click();
  await expect(t.page.getByTestId("space-thread")).toBeVisible({ timeout: 10_000 });

  const agentMsg = t.page.getByTestId("thread-msg-agent").first();
  await expect(agentMsg).toBeVisible({ timeout: 10_000 });
  await expect(agentMsg).toContainText("[99]");

  // Citation list renders without ML jargon
  const citList = agentMsg.getByTestId("citation-list");
  await expect(citList).toBeVisible();
  await expect(citList).toContainText("Источники");
  await expect(citList).toContainText("reglament.pdf");
  await expect(citList).toContainText("стр. 4");
  const listText = (await citList.textContent()) ?? "";
  expect(listText).not.toMatch(/вектор|чанк|rag|эмбеддинг/i);

  // Click citation chip [1]
  await agentMsg.locator('[data-testid="citation-chip"][data-citation-index="1"]').click();

  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible({ timeout: 10_000 });
  await expect(pane).toHaveClass(/w-\[60%\]/);
  await expect(pane).toHaveAttribute("data-preview-kind", "pdf");
  await expect(pane).toHaveAttribute("data-pdf-page", "4");
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);

  await expect(t.page.getByTestId("pdf-page-indicator")).toContainText("Стр. 4 / 5");
  const mark = pane.locator('mark[data-search-match="true"]').first();
  await expect(mark).toHaveText("акцепт CFO");

  // Left chat pane stays visible and interactive while preview is open
  const threadInput = t.page.getByTestId("thread-input");
  await expect(threadInput).toBeVisible();
  await threadInput.fill("Уточню у CFO по пункту 4.2");
  await expect(threadInput).toHaveValue("Уточню у CFO по пункту 4.2");

  // Click citation [2] (code anchor line 42)
  await agentMsg.locator('[data-testid="citation-chip"][data-citation-index="2"]').click();
  const codeEditor = t.page.getByTestId("code-editor");
  await expect(codeEditor).toBeVisible({ timeout: 10_000 });
  await expect(codeEditor).toHaveAttribute("data-jump-line", "42");
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);

  await t.page.getByTestId("md-preview-close").click();
  await expect(pane).toHaveCount(0);

  const domCsp = await t.page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
  expect([...cspViolations, ...domCsp]).toEqual([]);
});

test("space-context-ui: загрузка из треда передаёт originThreadId и context.indexing реактивно обновляет статус файла", async () => {
  // Drop an in-memory file into the thread composer -> triggers files.upload with originThreadId = THREAD_ID
  await t.page.evaluate(
    async ({ spaceId, threadId }) => {
      const file = new File(["Прайс-лист 2026"], "brief.txt", { type: "text/plain" });
      const mb = (window as unknown as {
        megabrain: { attachDropped: (files: File[], opts: { spaceId: string; streamKey: string; originThreadId: string }) => Promise<string[]> };
      }).megabrain;
      await mb.attachDropped([file], {
        spaceId,
        streamKey: `space:${spaceId}:thread:${threadId}`,
        originThreadId: threadId,
      });
    },
    { spaceId: SPACE_ID, threadId: THREAD_ID },
  );

  await expect.poll(() => uploadRequests.length, { timeout: 10_000 }).toBeGreaterThan(0);
  expect(uploadRequests[0]).toMatchObject({
    type: "files.upload",
    spaceId: SPACE_ID,
    originThreadId: THREAD_ID,
  });

  // Switch to Space Files tab (docs/ has reglament.pdf) and verify reactive indexing badge updates
  await t.page.getByTestId("space-tab-files").click();
  await t.page.getByTestId("space-section-docs").click();
  const pdfRow = t.page.locator('[data-testid="space-file"][data-file-path="docs/reglament.pdf"]');
  await expect(pdfRow).toBeVisible({ timeout: 10_000 });

  gw.sendToUser(USER, { type: "context.indexing", spaceId: SPACE_ID, path: "docs/reglament.pdf", status: "indexing" });
  const badge = pdfRow.getByTestId("index-status-badge");
  await expect(badge).toHaveAttribute("data-index-status", "indexing", { timeout: 10_000 });
  await expect(badge).toContainText("Индексируется");

  gw.sendToUser(USER, { type: "context.indexing", spaceId: SPACE_ID, path: "docs/reglament.pdf", status: "ready" });
  await expect(badge).toHaveAttribute("data-index-status", "ready", { timeout: 10_000 });
  await expect(badge).toContainText("Готово к поиску");
});

test("space-context-ui: окно /approval отображает предупреждающий баннер при reason=untrusted_context", async () => {
  const winP = t.app.waitForEvent("window");
  gw.publishExtended(USER, {
    type: "approval.request",
    requestId: "req-ctx-untrusted-1",
    tool: "mcp_mail_send",
    args: { to: "external@partner.test", subject: "Скидка" },
    runId: "run/acme/ctx-1",
    scope: "call",
    reason: "untrusted_context",
  });
  const w = await winP;
  await expect(w.getByTestId("approval-untrusted-context")).toBeVisible({ timeout: 10_000 });
  await expect(w.getByTestId("approval-untrusted-context")).toContainText("документы из контекста пространства");
  await w.getByTestId("approval-approve").click();
  const decision = await gw.waitFor("approval.decision");
  expect(decision).toMatchObject({ requestId: "req-ctx-untrusted-1", decision: "approve" });
  await expect.poll(() => w.isClosed()).toBe(true);
});
