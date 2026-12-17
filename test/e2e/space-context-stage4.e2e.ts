import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const USER = "user:42";
const SPACE_ID = "spc_ctx4_sales";
const THREAD_ID = "thr_s4_q4";
const NOW_ISO = "2026-12-15T00:00:00.000Z";
const ML_JARGON_RE = /\b(vlm|ocr|rag)\b|вектор|чанк|эмбеддинг/i;

let gw: MockGateway;
let cortex: MockCortex;
let t: LaunchedApp;
let caFile: string;
const cspViolations: string[] = [];
const consoleErrors: string[] = [];
const tableRequests: Array<{ path: string; spaceId?: string; threadId?: string }> = [];

test.beforeAll(async () => {
  gw = await startMockGateway();
  await gw.configureFiles({ enabled: true });
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  cortex.spaces.set(SPACE_ID, {
    id: SPACE_ID,
    slug: "sales-q4",
    title: "Продажи Q4",
    description: "Отчёты и аналитика продаж",
    status: "active",
    members: [{ userId: USER, name: "Елена", email: "elena@acme.test", role: "owner" }],
    agents: [{ agentId: "sales-report", title: "Аналитик", status: "active" }],
    connections: [],
  });

  gw.putFile("docs/sales.xlsx", "PK\x03\x04mock-xlsx", {
    spaceId: SPACE_ID,
    mediaType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });

  gw.publishThread(SPACE_ID, THREAD_ID, {
    type: "assistant.message",
    responseId: "resp-stage4-1",
    author: { kind: "agent", id: "harness", name: "Оркестратор" },
    text: "По таблице продаж лидируют Юг и Запад [1], а заказы хранятся в CRM Postgres [2].",
    citations: [
      {
        index: 1,
        citationId: "cit-s4-table",
        sourceId: "docs/sales.xlsx",
        scope: `shared:${SPACE_ID}`,
        spaceId: SPACE_ID,
        filePath: "docs/sales.xlsx",
        title: "sales.xlsx",
        sectionPath: "Регионы",
        snippet: "Юг: 185000, Запад: 115000",
        anchor: { kind: "table", sheet: "Регионы", rowStart: 2, rowEnd: 3, col: "Выручка" },
      },
      {
        index: 2,
        citationId: "cit-s4-db",
        sourceId: "mcp:pg_sales/orders",
        scope: `shared:${SPACE_ID}`,
        spaceId: SPACE_ID,
        title: "CRM Postgres",
        sectionPath: "public.orders",
        snippet: "Таблица orders (id, customer_id, total_amount, created_at)",
        anchor: { kind: "db", connectionId: "pg_sales", table: "orders" },
      },
    ],
  });

  gw.onRawMessage = (_sender, m, reply) => {
    const reqId = String(m.requestId ?? "");
    if (m.type === "threads.list") {
      reply({
        type: "threads.listing",
        requestId: reqId,
        spaceId: String(m.spaceId),
        threads: [{ id: THREAD_ID, spaceId: SPACE_ID, title: "#отчёт-q4", updatedAt: NOW_ISO, messageCount: 1 }],
      });
      return;
    }
    if (m.type === "spaces.unread.sync") {
      reply({ type: "spaces.unread.snapshot", requestId: reqId, spaces: [] });
      return;
    }
    if (m.type === "contexts.active") {
      reply({
        type: "contexts.active.result",
        requestId: reqId,
        items: [],
        hasDepartmentContext: false,
        hasCompanyContext: false,
      });
      return;
    }
    if (m.type === "context.table") {
      tableRequests.push({
        path: String(m.path),
        ...(typeof m.spaceId === "string" ? { spaceId: m.spaceId } : {}),
        ...(typeof m.threadId === "string" ? { threadId: m.threadId } : {}),
      });
      reply({
        type: "context.table.result",
        requestId: reqId,
        path: String(m.path),
        format: "xlsx",
        sheets: [
          {
            name: "Итоги",
            columns: ["Показатель", "Значение"],
            rows: [
              { Показатель: "Всего", Значение: 420000 },
              { Показатель: "План", Значение: 400000 },
            ],
            totalRows: 2,
            truncated: false,
          },
          {
            name: "Регионы",
            columns: ["Регион", "Выручка", "Менеджер"],
            rows: [
              { Регион: "Север", Выручка: 120000, Менеджер: "Анна" },
              { Регион: "Юг", Выручка: 185000, Менеджер: "Борис" },
              { Регион: "Запад", Выручка: 115000, Менеджер: "Вера" },
            ],
            totalRows: 1250,
            truncated: true,
          },
        ],
      });
      return;
    }
  };

  caFile = join(mkdtempSync(join(tmpdir(), "mb-ctx4-ca-")), "ca.pem");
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
    if (msg.type() === "error") {
      consoleErrors.push(text);
    }
  });
  t.page.on("pageerror", (err) => {
    consoleErrors.push(err.message);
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

test("Stage 4: table citation opens 60% TablePreviewPane with sheet/rows highlighted, tab switch & filter, db citation inline notice, Files tab .xlsx preview, 0 dialogs & 0 CSP violations", async () => {
  // 1. Open Space -> thread #отчёт-q4
  await t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_ID}"]`).click();
  await expect(t.page.getByTestId("space-thread")).toBeVisible({ timeout: 10_000 });

  const agentMsg = t.page.getByTestId("thread-msg-agent").first();
  await expect(agentMsg).toBeVisible({ timeout: 10_000 });

  // Verify CitationList displays formatted table & db locations with zero ML jargon
  const citationList = agentMsg.getByTestId("citation-list");
  await expect(citationList).toBeVisible();
  await expect(citationList).toContainText("Лист «Регионы», стр. 2–3");
  await expect(citationList).toContainText("БД · orders");
  expect((await citationList.textContent()) ?? "").not.toMatch(ML_JARGON_RE);

  // 2. Click table citation [1] -> opens TablePreviewPane in w-[60%] on sheet "Регионы" with rows 2-3 & column highlighted
  await agentMsg.locator('[data-testid="citation-source-item"][data-citation-kind="table"]').click();
  const previewPane = t.page.getByTestId("file-preview-pane");
  await expect(previewPane).toBeVisible({ timeout: 10_000 });
  await expect(previewPane).toHaveClass(/w-\[60%\]/);
  await expect(previewPane).toHaveAttribute("data-preview-kind", "table");
  await expect(previewPane).toHaveAttribute("data-active-sheet", "Регионы");
  await expect(previewPane.getByTestId("table-grid")).toBeVisible();
  await expect(previewPane.getByTestId("table-summary")).toHaveText("1250 строк · 3 колонок");
  await expect(previewPane.getByTestId("table-truncated-notice")).toHaveText("Показаны первые 3 из 1250 строк");

  // Highlighted rows 2 and 3 + column "Выручка"
  const highlightedRows = previewPane.locator('tr[data-row-highlighted="true"]');
  await expect(highlightedRows).toHaveCount(2);
  await expect(highlightedRows.nth(0)).toHaveAttribute("data-row-number", "2");
  await expect(highlightedRows.nth(1)).toHaveAttribute("data-row-number", "3");
  await expect(previewPane.locator('th[data-col-highlighted="true"]')).toHaveAttribute("data-col-name", "Выручка");

  // Strict AGENTS.md & CSP checks: 0 dialogs, 0 inline styles, left chat pane stays interactive
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(previewPane.locator("[style]")).toHaveCount(0);
  const threadInput = t.page.getByTestId("thread-input");
  await expect(threadInput).toBeVisible();
  await threadInput.fill("Проверила выручку по регионам");
  await expect(threadInput).toHaveValue("Проверила выручку по регионам");

  expect(tableRequests.some((r) => r.path === "docs/sales.xlsx" && r.spaceId === SPACE_ID && r.threadId === THREAD_ID)).toBe(true);

  // 3. Switch sheet tab to "Итоги" and back to "Регионы", then filter rows
  await previewPane.locator('[data-testid="table-sheet-tab"][data-sheet-name="Итоги"]').click();
  await expect(previewPane).toHaveAttribute("data-active-sheet", "Итоги");
  await expect(previewPane.getByTestId("table-row")).toHaveCount(2);
  await expect(previewPane.getByTestId("table-truncated-notice")).toHaveCount(0);

  await previewPane.locator('[data-testid="table-sheet-tab"][data-sheet-name="Регионы"]').click();
  await previewPane.getByTestId("table-filter-input").fill("Запад");
  const filteredRows = previewPane.getByTestId("table-row");
  await expect(filteredRows).toHaveCount(1);
  await expect(filteredRows.first()).toHaveAttribute("data-row-number", "3");
  await expect(previewPane.locator('mark[data-search-match="true"]').first()).toHaveText("Запад");

  // Close preview pane -> restores full width
  await t.page.getByTestId("md-preview-close").click();
  await expect(previewPane).toHaveCount(0);

  // 4. Click db citation [2] -> renders inline db-citation-notice without modal or crash
  await agentMsg.locator('[data-testid="citation-source-item"][data-citation-kind="db"]').click();
  const dbNotice = t.page.getByTestId("db-citation-notice");
  await expect(dbNotice).toBeVisible();
  await expect(dbNotice).toContainText("Источник базы данных: CRM Postgres · таблица orders");
  await expect(dbNotice).toContainText("Таблица orders");
  await expect(previewPane).toHaveCount(0);
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);
  await t.page.getByTestId("db-citation-notice-close").click();
  await expect(dbNotice).toHaveCount(0);

  // 5. Open Space «Файлы» tab -> «Документы» section and click docs/sales.xlsx -> opens TablePreviewPane in w-[60%]
  await t.page.getByTestId("space-tab-files").click();
  await t.page.getByRole("tab", { name: "Документы" }).click();
  const xlsxItem = t.page.locator('[data-testid="space-file"][data-file-path="docs/sales.xlsx"] [data-testid="space-open"]');
  await expect(xlsxItem).toBeVisible({ timeout: 10_000 });
  await xlsxItem.click();
  await expect(previewPane).toBeVisible({ timeout: 10_000 });
  await expect(previewPane).toHaveClass(/w-\[60%\]/);
  await expect(previewPane).toHaveAttribute("data-preview-kind", "table");
  await expect(previewPane.getByTestId("table-grid")).toBeVisible();
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);
  await t.page.getByTestId("md-preview-close").click();
  await expect(previewPane).toHaveCount(0);

  // 6. Zero console errors and zero CSP violations across the entire session
  const domCsp = await t.page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
  expect([...cspViolations, ...domCsp]).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
