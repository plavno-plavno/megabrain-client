import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { compileDocx, createBlueprintFromTemplate } from "../../src/shared/docx-kit/index.js";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const USER = "user:42";
const SPACE_ID = "spc_perf2";
const THREAD_ID = "thr_long_300";

let gw: MockGateway;
let cortex: MockCortex;
let t: LaunchedApp;
let caFile: string;
let contextsListCalls = 0;
const cspViolations: string[] = [];
const pageErrors: string[] = [];

function build500RowCsv(): Uint8Array {
  const lines = ["Код,Отдел,Сумма,Статус"];
  for (let i = 1; i <= 500; i += 1) {
    lines.push(`K-${i},Отдел-${i},${i * 100},active`);
  }
  return new TextEncoder().encode(lines.join("\n"));
}

async function countAppInlineStyles(): Promise<number> {
  return t.page.evaluate(() =>
    Array.from(document.querySelectorAll("[style]")).filter(
      (el) => el.tagName.toLowerCase() !== "next-route-announcer" && !el.closest("next-route-announcer"),
    ).length,
  );
}

test.beforeAll(async () => {
  gw = await startMockGateway();
  await gw.configureFiles({ enabled: true });
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  cortex.spaces.set(SPACE_ID, {
    id: SPACE_ID,
    slug: "perf-stage2",
    title: "Стенд производительности 2",
    description: "Проверка виртуализации и кэша контекстов",
    status: "active",
    members: [{ userId: USER, name: "Анна", email: "anna@acme.test", role: "owner" }],
    agents: [{ agentId: "analyst", title: "Аналитик", status: "active" }],
    connections: [],
  });

  // Seed files: TypeScript code, DOCX blueprint, and 500-row CSV table.
  gw.putFile(
    "docs/service.ts",
    new TextEncoder().encode("export function sum(a: number, b: number): number {\n  return a + b;\n}\n"),
    { mediaType: "text/plain; charset=utf-8" },
  );
  const docxCompiled = await compileDocx(createBlueprintFromTemplate("report", "Отчёт этапа 2"));
  gw.putFile("docs/perf-doc.docx", docxCompiled.bytes);
  gw.putFile("docs/big-500.csv", build500RowCsv(), { mediaType: "text/csv; charset=utf-8" });

  // Seed 300 messages in SPACE_ID/THREAD_ID for chat virtualization check.
  for (let i = 1; i <= 300; i += 1) {
    if (i % 2 === 1) {
      gw.publishThread(SPACE_ID, THREAD_ID, {
        type: "thread.message",
        messageId: `tm-${i}`,
        seq: i,
        text: `Сообщение участника #${i}`,
        author: { kind: "user", id: USER, name: "Анна", role: "owner" },
      });
    } else {
      gw.publishThread(SPACE_ID, THREAD_ID, {
        type: "assistant.message",
        responseId: `tm-${i}`,
        seq: i,
        text: `Ответ агента #${i}`,
        author: { kind: "agent", id: "harness", name: "Оркестратор" },
      });
    }
  }

  gw.onRawMessage = (_sender, m, reply) => {
    const requestId = typeof m.requestId === "string" ? m.requestId : "r-0";
    if (m.type === "threads.list" && m.spaceId === SPACE_ID) {
      reply({
        type: "threads.listing",
        requestId,
        spaceId: SPACE_ID,
        threads: [
          {
            id: THREAD_ID,
            spaceId: SPACE_ID,
            title: "Длинная лента 300",
            messageCount: 300,
            latestSeq: 300,
            lastReadSeq: 300,
            unreadCount: 0,
            unreadMentions: 0,
            updatedAt: "2026-12-18T00:00:00Z",
          },
        ],
      });
      return;
    }
    if (m.type === "spaces.unread.sync") {
      reply({ type: "spaces.unread.snapshot", requestId, spaces: [] });
      return;
    }
    if (m.type === "context.table") {
      // Force fallback to ExecutorHost `internal.parseTabular` (verifying direct Uint8Array parsing).
      reply({ type: "error", code: "unavailable", message: "use local executor", ref: requestId });
      return;
    }
    if (m.type === "contexts.active") {
      reply({
        type: "contexts.active.result",
        requestId,
        items: [],
        hasDepartmentContext: false,
        hasCompanyContext: false,
      });
      return;
    }
    if (m.type === "contexts.list") {
      contextsListCalls += 1;
      reply({
        type: "contexts.listing",
        requestId,
        contexts:
          m.spaceId === SPACE_ID
            ? [
                {
                  id: "ctx_perf2",
                  level: "space",
                  scopeId: `shared:${SPACE_ID}`,
                  spaceId: SPACE_ID,
                  name: "База проекта 2",
                  description: "Материалы проекта",
                  isDefault: false,
                  verified: false,
                  memberCount: 2,
                  shareCount: 0,
                  createdBy: USER,
                  updatedAt: "2026-12-18T00:00:00Z",
                },
              ]
            : [],
      });
      return;
    }
  };

  const dir = mkdtempSync(join(tmpdir(), "mb-s2-ca-"));
  caFile = join(dir, "ca.pem");
  writeFileSync(caFile, gw.ca);

  t = await launchApp({
    MB_CORTEX_URL: cortex.url,
    MB_GATEWAY_URL: gw.url,
    MB_GATEWAY_CA_FILE: caFile,
    MB_E2E_BROWSER: "follow",
  });

  t.page.on("console", (msg) => {
    const txt = msg.text();
    if (/Content Security Policy|Refused to apply inline style/i.test(txt)) cspViolations.push(txt);
  });
  t.page.on("pageerror", (err) => {
    pageErrors.push(`${err.message}\n${err.stack ?? ""}`);
  });

  await t.page.evaluate(() => {
    (window as unknown as { __csp?: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __csp?: string[] }).__csp?.push(`${e.violatedDirective}:${e.blockedURI}`);
    });
  });

  await expect(t.page.getByTestId("login")).toBeVisible();
  await t.page.getByTestId("login-button").click();
  await expect(t.page.getByTestId("connection")).toHaveAttribute("data-state", "online", { timeout: 15_000 });
});

test.afterAll(async () => {
  await t?.app.close();
  await gw?.close();
  await cortex?.close();
});

test("Stage 2 E2E: стартовый экран без CodeMirror, ленивое открытие .ts в w-[60%] без модалок и inline style", async () => {
  const initialScripts = await t.page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLScriptElement>("script[src]")).map((s) => s.getAttribute("src") ?? ""),
  );
  const initialChunks = await t.page.evaluate(() => {
    const list = (window as unknown as { webpackChunk_N_E?: unknown[][] }).webpackChunk_N_E ?? [];
    return list.flatMap((entry) => (Array.isArray(entry?.[0]) ? (entry[0] as (string | number)[]).map(String) : []));
  });
  expect(initialScripts.length).toBeGreaterThan(0);
  expect(initialChunks.length).toBeGreaterThan(0);
  expect(initialScripts.some((u) => /codemirror|lezer/i.test(u))).toBe(false);
  expect(await countAppInlineStyles()).toBe(0);

  // Open .ts file in right-side 60% split pane — lazily loads CodeMirror + TypeScript grammar.
  await t.page.getByTestId("nav-files").click();
  await t.page.getByRole("tab", { name: "Документы" }).click();
  const tsRow = t.page.locator('[data-testid="space-file"]').filter({ hasText: "service.ts" });
  await expect(tsRow).toBeVisible();
  await tsRow.getByTestId("space-open").click();

  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible({ timeout: 15_000 });
  await expect(pane.getByTestId("editor-language")).toHaveText("TypeScript");
  await expect(pane.getByTestId("code-editor")).toBeVisible({ timeout: 15_000 });

  const paneClass = (await pane.getAttribute("class")) ?? "";
  expect(paneClass).toContain("w-[60%]");
  expect(await t.page.locator('[role="dialog"]').count()).toBe(0);
  // Light DOM inside pane + CodeEditor shadow wrapper must have 0 inline `style` attributes
  // (CodeMirror 6 sets CSSOM styles internally on its own shadow-DOM lines/gutters without CSP violations).
  const lightDomAndWrapStyles = await t.page.evaluate(() => {
    const p = document.querySelector('[data-testid="file-preview-pane"]');
    if (!p) return -1;
    const lightCount = p.querySelectorAll("[style]").length;
    const host = p.querySelector('[data-testid="code-editor"]');
    const wrapHasStyle = host?.shadowRoot?.querySelector(".cm-shadow-wrap")?.hasAttribute("style") ? 1 : 0;
    return lightCount + wrapHasStyle;
  });
  expect(lightDomAndWrapStyles).toBe(0);

  // Lazy webpack chunks (CodeMirror + TypeScript grammar + SpaceFiles/FilePreviewPane) were loaded on demand.
  const afterOpenChunks = await t.page.evaluate(() => {
    const list = (window as unknown as { webpackChunk_N_E?: unknown[][] }).webpackChunk_N_E ?? [];
    return list.flatMap((entry) => (Array.isArray(entry?.[0]) ? (entry[0] as (string | number)[]).map(String) : []));
  });
  expect(afterOpenChunks.length).toBeGreaterThan(initialChunks.length);

  await pane.getByTestId("md-preview-close").click();
  await expect(pane).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test("Stage 2 E2E: частый стриминг 200 дельт + одновременный ввод в ChatComposer и таблица 500 строк + переход на строку 350", async () => {
  await t.page.getByTestId("nav-dialog").click();
  const input = t.page.getByTestId("input");
  await expect(input).toBeVisible();

  // Stream 200 rapid deltas while concurrently typing in the isolated composer.
  for (let i = 1; i <= 100; i += 1) {
    gw.publish(USER, { type: "assistant.delta", responseId: "resp-s2-burst", text: `tok${i} ` });
  }
  await input.fill("Черновик во время стриминга");
  for (let i = 101; i <= 200; i += 1) {
    gw.publish(USER, { type: "assistant.delta", responseId: "resp-s2-burst", text: `tok${i} ` });
  }
  gw.publishExtended(USER, {
    type: "assistant.message",
    responseId: "resp-s2-burst",
    text: "Готовый анализ таблицы [1]",
    citations: [
      {
        index: 1,
        citationId: "cit-table-350",
        scope: `personal:${USER}`,
        sourceId: "docs/big-500.csv",
        filePath: "docs/big-500.csv",
        title: "big-500.csv",
        snippet: "Строка 350",
        anchor: { kind: "table", sheet: "big-500", rowStart: 350, rowEnd: 350, col: "Сумма" },
      },
    ],
  });

  await expect(t.page.getByTestId("msg-assistant").last()).toHaveAttribute("data-final", "true", { timeout: 10_000 });
  await expect(t.page.getByTestId("msg-assistant").last()).toContainText("Готовый анализ таблицы");
  await expect(input).toHaveValue("Черновик во время стриминга");
  await input.fill("");

  // Click citation [1] -> opens virtualized 500-row TablePreviewPane in w-[60%] and jumps to row 350.
  await t.page.getByTestId("citation-chip").last().click();
  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible({ timeout: 10_000 });
  await expect(pane.getByTestId("table-grid")).toBeVisible({ timeout: 10_000 });

  const row350 = pane.locator('tr[data-row-number="350"]');
  await expect(row350).toBeVisible({ timeout: 10_000 });
  await expect(row350).toHaveAttribute("data-row-highlighted", "true");

  const trCount = await pane.locator("tbody tr").count();
  expect(trCount).toBeGreaterThan(0);
  expect(trCount).toBeLessThan(100);
  expect((await pane.getAttribute("class")) ?? "").toContain("w-[60%]");
  expect(await t.page.locator('[role="dialog"]').count()).toBe(0);
  expect(await pane.locator("[style]").count()).toBe(0);

  await pane.getByTestId("md-preview-close").click();
  await expect(pane).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test("Stage 2 E2E: редактирование и сохранение .docx в w-[60%] через ExecutorHost без inline style", async () => {
  await t.page.getByTestId("nav-files").click();
  await t.page.getByRole("tab", { name: "Документы" }).click();
  const docxRow = t.page.locator('[data-testid="space-file"]').filter({ hasText: "perf-doc.docx" });
  await expect(docxRow).toBeVisible();
  await docxRow.getByTestId("space-open").click();

  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible({ timeout: 15_000 });
  await expect(pane.getByTestId("docx-sheet")).toBeVisible({ timeout: 15_000 });
  expect((await pane.getAttribute("class")) ?? "").toContain("w-[60%]");
  expect(await t.page.locator('[role="dialog"]').count()).toBe(0);
  expect(await pane.locator("[style]").count()).toBe(0);

  // Edit header and save via ExecutorHost compileDocx.
  const headerInput = pane.getByTestId("docx-header-input");
  await headerInput.fill("Колонтитул этапа 2");
  await expect(pane.getByTestId("docx-dirty-badge")).toBeVisible();

  await pane.getByTestId("docx-save").click();
  await expect(pane.getByTestId("docx-save-status")).toBeVisible({ timeout: 15_000 });
  await expect(pane.getByTestId("docx-dirty-badge")).toBeHidden();
  expect(await pane.locator("[style]").count()).toBe(0);

  await pane.getByTestId("md-preview-close").click();
  await expect(pane).toBeHidden();
  expect(pageErrors).toEqual([]);
});

test("Stage 2 E2E: чат 300 сообщений виртуализирован (<= 60 узлов) и повторное открытие [+] без всплеска listContexts", async () => {
  const spaceNav = t.page.locator('[data-testid="space-nav-item"]').filter({ hasText: "Стенд производительности 2" });
  await expect(spaceNav).toBeVisible({ timeout: 10_000 });
  await spaceNav.click();

  const threadCol = t.page.getByTestId("thread-column");
  await expect(threadCol).toBeVisible({ timeout: 15_000 });
  await expect(threadCol).toHaveAttribute("data-virtualized", "true");

  const mountedFeedItems = await threadCol.locator("[data-virtual-feed-item]").count();
  expect(mountedFeedItems).toBeGreaterThan(0);
  expect(mountedFeedItems).toBeLessThanOrEqual(60);
  expect(await threadCol.locator("[style]").count()).toBe(0);

  // Open [+] context picker first time -> populates SWR/TTL cache.
  const callsBeforeFirst = contextsListCalls;
  await t.page.getByTestId("context-bar-add").click();
  await expect(t.page.getByTestId("share-context-dialog")).toBeVisible();
  await expect(t.page.getByTestId("attach-context-select")).toBeVisible({ timeout: 10_000 });
  const callsAfterFirst = contextsListCalls;
  expect(callsAfterFirst).toBeGreaterThan(callsBeforeFirst);

  await t.page.getByTestId("share-context-close").click();
  await expect(t.page.getByTestId("share-context-dialog")).toBeHidden();

  // Re-open [+] within 15s TTL -> 0 redundant contexts.list requests!
  await t.page.getByTestId("context-bar-add").click();
  await expect(t.page.getByTestId("share-context-dialog")).toBeVisible();
  await expect(t.page.getByTestId("attach-context-select")).toBeVisible({ timeout: 10_000 });
  expect(contextsListCalls).toBe(callsAfterFirst);

  await t.page.getByTestId("share-context-close").click();
  await expect(t.page.getByTestId("share-context-dialog")).toBeHidden();

  // Final strict CSP & error audit across the whole session.
  const pageCsp = await t.page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
  expect(pageCsp).toEqual([]);
  expect(cspViolations).toEqual([]);
  expect(pageErrors).toEqual([]);
});
