import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const USER = "user:42";
const SPACE_ID = "spc_ctx2_1";
const THREAD_ORDER = "thr_order_prep";
const THREAD_DECISIONS = "thr_decisions";

// Minimal valid 1x1 PNG binary
const REAL_PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

let gw: MockGateway;
let cortex: MockCortex;
let t: LaunchedApp;
let caFile: string;
const cspViolations: string[] = [];

test.beforeAll(async () => {
  gw = await startMockGateway();
  await gw.configureFiles({ enabled: true });
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  cortex.spaces.set(SPACE_ID, {
    id: SPACE_ID,
    slug: "romashka-q4",
    title: "Q4 Ромашка",
    description: "Сканы договоров и согласования",
    status: "active",
    members: [{ userId: USER, name: "Елена", email: "elena@acme.test", role: "editor" }],
    agents: [{ agentId: "sales-report", title: "Аналитик", status: "active" }],
    connections: [],
  });

  gw.putFile("inbox/addendum-scan.png", REAL_PNG_BYTES, { spaceId: SPACE_ID, mediaType: "image/png" });
  gw.putFile("docs/scanned-contract.pdf", "%PDF-1.4\n", { spaceId: SPACE_ID, mediaType: "application/pdf" });

  // Target thread referenced by thread summary citation [3]
  gw.publishThread(SPACE_ID, THREAD_DECISIONS, {
    type: "thread.message",
    messageId: "m-decision-1",
    author: { kind: "user", id: USER, name: "Елена" },
    text: "Итоговое решение: согласуем скидку 7% при 100% предоплате до пятницы.",
    seq: 1,
  });

  // Active thread with Stage 2 citations: image bbox [1], scanned PDF [2], thread summary [3]
  gw.publishThread(SPACE_ID, THREAD_ORDER, {
    type: "assistant.message",
    responseId: "resp-stage2-1",
    author: { kind: "agent", id: "harness", name: "Оркестратор" },
    text: "На скане допсоглашения указана скидка 7% [1], по скану регламента нужен акцепт CFO [2], решение уже утверждено в обсуждении [3].",
    citations: [
      {
        index: 1,
        citationId: "cit-img-1",
        sourceId: "inbox/addendum-scan.png",
        scope: `shared:${SPACE_ID}`,
        spaceId: SPACE_ID,
        filePath: "inbox/addendum-scan.png",
        title: "addendum-scan.png",
        sectionPath: "Пункт 2",
        snippet: "Скидка 7% при полной предоплате до пятницы.",
        anchor: { kind: "image", bbox: [0.1, 0.25, 0.85, 0.45], quote: "Скидка 7%" },
      },
      {
        index: 2,
        citationId: "cit-scan-pdf-2",
        sourceId: "docs/scanned-contract.pdf",
        scope: `shared:${SPACE_ID}`,
        spaceId: SPACE_ID,
        filePath: "docs/scanned-contract.pdf",
        title: "scanned-contract.pdf",
        sectionPath: "Стр. 2",
        snippet: "Скидка свыше 5% требует обязательный акцепт CFO.",
        anchor: { kind: "image", page: 2, quote: "акцепт CFO" },
      },
      {
        index: 3,
        citationId: "cit-thread-3",
        sourceId: `thread:${THREAD_DECISIONS}`,
        scope: `shared:${SPACE_ID}`,
        spaceId: SPACE_ID,
        title: "Решения по скидкам",
        snippet: "Итоговое решение: согласуем скидку 7% при 100% предоплате.",
        anchor: { kind: "message", threadId: THREAD_DECISIONS, messageId: "m-decision-1", seq: 1 },
      },
    ],
  });

  gw.onRawMessage = (_sender, m, reply) => {
    if (m.type === "threads.list") {
      reply({
        type: "threads.listing",
        requestId: m.requestId,
        spaceId: m.spaceId,
        threads: [
          { id: THREAD_ORDER, spaceId: m.spaceId, title: "Подготовка заказа", updatedAt: "2026-12-14T11:00:00Z", messageCount: 1 },
          { id: THREAD_DECISIONS, spaceId: m.spaceId, title: "Решения по скидкам", updatedAt: "2026-12-14T10:00:00Z", messageCount: 1 },
        ],
      });
      return;
    }
    if (m.type === "spaces.unread.sync") {
      reply({ type: "spaces.unread.snapshot", requestId: m.requestId, spaces: [] });
      return;
    }
    if (m.type === "context.blocks") {
      if (m.path === "inbox/addendum-scan.png") {
        reply({
          type: "context.blocks.result",
          requestId: m.requestId,
          path: m.path,
          mediaType: "image/png",
          blocks: [
            {
              blockIndex: 0,
              parentId: "img:r0",
              sectionPath: "Пункт 2",
              text: "Скидка 7% при полной предоплате до пятницы.",
              modality: "ocr",
              anchor: { kind: "image", bbox: [0.1, 0.25, 0.85, 0.45], quote: "Скидка 7%" },
            },
            {
              blockIndex: 1,
              parentId: "img:r1",
              sectionPath: "Подписи",
              text: "Финансовый директор Иванов И.И.",
              modality: "ocr",
              anchor: { kind: "image", bbox: [0.15, 0.72, 0.88, 0.92], quote: "Иванов И.И." },
            },
          ],
        });
        return;
      }
      reply({
        type: "context.blocks.result",
        requestId: m.requestId,
        path: m.path,
        mediaType: "application/pdf",
        totalPages: 2,
        blocks: [
          { blockIndex: 0, parentId: "p1", sectionPath: "Стр. 1", text: "Титульный лист.", anchor: { kind: "pdf", page: 1 } },
          {
            blockIndex: 1,
            parentId: "p2",
            sectionPath: "Стр. 2 · Скан",
            text: "Пункт 4.2: скидка свыше 5% требует обязательный акцепт CFO.",
            modality: "ocr",
            anchor: { kind: "image", page: 2, bbox: [0.1, 0.2, 0.85, 0.4], quote: "акцепт CFO" },
          },
        ],
      });
      return;
    }
  };

  caFile = join(mkdtempSync(join(tmpdir(), "mb-ctx2-ca-")), "ca.pem");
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

test("Stage 2: image citation opens 60% ImagePreviewPane with SVG bbox, zoom, Recognized Text, scanned PDF badge, thread jump, and 0 CSP errors", async () => {
  const spaceNav = t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_ID}"]`);
  await expect(spaceNav).toBeVisible({ timeout: 10_000 });
  await spaceNav.click();
  await expect(t.page.getByTestId("space-thread")).toBeVisible({ timeout: 10_000 });

  const agentMsg = t.page.getByTestId("thread-msg-agent").first();
  await expect(agentMsg).toBeVisible({ timeout: 10_000 });

  // CitationList formats image bbox + scanned PDF + thread summary without ML jargon
  const citList = agentMsg.getByTestId("citation-list");
  await expect(citList).toContainText("addendum-scan.png");
  await expect(citList).toContainText("область");
  await expect(citList).toContainText("scanned-contract.pdf");
  await expect(citList).toContainText("стр. 2");
  await expect(citList).toContainText("Решения по скидкам");
  const listText = (await citList.textContent()) ?? "";
  expect(listText).not.toMatch(/\b(vlm|ocr|rag)\b|вектор|чанк|эмбеддинг/i);

  // 1. Click image citation [1] -> 60% split view with SVG bbox overlay & zoom & 0 dialogs
  await agentMsg.locator('[data-testid="citation-chip"][data-citation-index="1"]').click();
  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible({ timeout: 10_000 });
  await expect(pane).toHaveClass(/w-\[60%\]/);
  await expect(pane).toHaveAttribute("data-preview-kind", "image");
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);

  await expect(pane.getByTestId("image-preview-img")).toBeVisible({ timeout: 10_000 });
  const rect = pane.getByTestId("image-bbox-rect");
  await expect(rect).toBeVisible();
  await expect(rect).toHaveAttribute("x", "100");
  await expect(rect).toHaveAttribute("y", "250");
  await expect(rect).toHaveAttribute("width", "750");
  await expect(rect).toHaveAttribute("height", "200");

  // Left chat pane remains visible & interactive
  const threadInput = t.page.getByTestId("thread-input");
  await expect(threadInput).toBeVisible();
  await threadInput.fill("Проверила скан допсоглашения");
  await expect(threadInput).toHaveValue("Проверила скан допсоглашения");

  // Zoom controls work under strict CSP
  await pane.getByTestId("image-zoom-in").click();
  await expect(pane).toHaveAttribute("data-zoom", "125");
  await pane.getByTestId("image-zoom-reset").click();
  await expect(pane).toHaveAttribute("data-zoom", "100");
  await pane.getByTestId("image-zoom-out").click();
  await expect(pane).toHaveAttribute("data-zoom", "75");

  // Recognized text toggle & block click switches active bbox
  const textToggle = pane.getByTestId("image-recognized-text-toggle");
  await expect(textToggle).toBeVisible({ timeout: 10_000 });
  await textToggle.click();
  const textPanel = pane.getByTestId("image-recognized-text-panel");
  await expect(textPanel).toBeVisible();
  await expect(textPanel.locator('mark[data-search-match="true"]').first()).toHaveText("Скидка 7%");
  await textPanel.getByTestId("image-recognized-block").nth(1).click();
  await expect(pane.getByTestId("image-bbox-rect")).toHaveAttribute("data-bbox", "0.15,0.72,0.88,0.92");

  // 2. Click scanned PDF citation [2] -> PdfPagesPreviewPane page 2 with «Распознано со скана» badge
  await agentMsg.locator('[data-testid="citation-chip"][data-citation-index="2"]').click();
  await expect(pane).toHaveAttribute("data-preview-kind", "pdf", { timeout: 10_000 });
  await expect(pane).toHaveAttribute("data-pdf-page", "2");
  await expect(pane.getByTestId("pdf-scanned-badge")).toContainText("Распознано со скана");
  await expect(pane.locator('mark[data-search-match="true"]').first()).toHaveText("акцепт CFO");
  await t.page.getByTestId("md-preview-close").click();

  // 3. Click thread summary citation [3] -> navigates directly to #decisions thread
  await agentMsg.locator('[data-testid="citation-chip"][data-citation-index="3"]').click();
  await expect(t.page.getByTestId("space-thread")).toContainText("Итоговое решение: согласуем скидку 7%", { timeout: 10_000 });

  // 4. Click PNG in Space Files tab -> opens inline 60% ImagePreviewPane (not OS shell)
  await t.page.getByTestId("space-tab-files").click();
  const imgRow = t.page.locator('[data-testid="space-file"][data-file-path="inbox/addendum-scan.png"]');
  await expect(imgRow).toBeVisible({ timeout: 10_000 });
  await imgRow.getByTestId("space-open").click();
  await expect(t.page.getByTestId("file-preview-pane")).toHaveAttribute("data-preview-kind", "image", { timeout: 10_000 });
  await expect(t.page.getByTestId("file-preview-pane")).toHaveClass(/w-\[60%\]/);
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);

  // Zero CSP violations throughout the entire Stage 2 session
  const domCsp = await t.page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
  expect([...cspViolations, ...domCsp]).toEqual([]);
});
