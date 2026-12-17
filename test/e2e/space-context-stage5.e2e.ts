import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const USER = "user:42";
const SPACE_SALES = "spc_ctx5_sales";
const SPACE_EMPTY_DEPT = "spc_ctx5_empty";
const THREAD_SALES = "thr_s5_deals";
const THREAD_EMPTY = "thr_s5_drafts";
const NOW_ISO = "2026-12-17T10:00:00.000Z";
const FUTURE_EXPIRY = "2099-09-01T00:00:00.000Z";
const PAST_EXPIRY = "2024-01-01T00:00:00.000Z";
const ML_JARGON_RE = /\b(vlm|ocr|rag)\b|вектор|чанк|эмбеддинг/i;

let gw: MockGateway;
let cortex: MockCortex;
let t: LaunchedApp;
let caFile: string;
const cspViolations: string[] = [];
const consoleErrors: string[] = [];
const blockRequests: Array<{ path: string; spaceId?: string; sourceScope?: string }> = [];

test.beforeAll(async () => {
  gw = await startMockGateway();
  await gw.configureFiles({ enabled: true });
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  cortex.spaces.set(SPACE_SALES, {
    id: SPACE_SALES,
    slug: "sales-deals",
    title: "Сделки Q4",
    description: "Работа со сделками отдела продаж",
    status: "active",
    members: [{ userId: USER, name: "Елена", email: "elena@acme.test", role: "owner" }],
    agents: [{ agentId: "sales-helper", title: "Помощник продаж", status: "active" }],
    connections: [],
  });

  cortex.spaces.set(SPACE_EMPTY_DEPT, {
    id: SPACE_EMPTY_DEPT,
    slug: "drafts-only",
    title: "Черновики",
    description: "Пространство без контекста департамента",
    status: "active",
    members: [{ userId: USER, name: "Елена", email: "elena@acme.test", role: "owner" }],
    agents: [],
    connections: [],
  });

  gw.publishThread(SPACE_SALES, THREAD_SALES, {
    type: "assistant.message",
    responseId: "resp-stage5-1",
    author: { kind: "agent", id: "harness", name: "Оркестратор" },
    text: "Согласно корпоративному стандарту отсрочка до 14 дней [1], старый прайс 2024 года более не актуален [2].",
    citations: [
      {
        index: 1,
        citationId: "cit-s5-company",
        sourceId: "docs/company-policy.pdf",
        scope: "company:acme",
        filePath: "docs/company-policy.pdf",
        title: "company-policy.pdf",
        sectionPath: "Условия оплаты",
        snippet: "Стандартная отсрочка платежа — до 14 календарных дней.",
        anchor: { kind: "pdf", page: 2, quote: "14 календарных дней" },
        verified: true,
        level: "company",
      },
      {
        index: 2,
        citationId: "cit-s5-expired",
        sourceId: "docs/old-price-2024.pdf",
        scope: "dept:7",
        filePath: "docs/old-price-2024.pdf",
        title: "old-price-2024.pdf",
        sectionPath: "Тарифы 2024",
        snippet: "Устаревшие тарифы 2024 года.",
        anchor: { kind: "pdf", page: 1 },
        verified: true,
        level: "department",
        departmentName: "Продажи",
        expiresAt: PAST_EXPIRY,
      },
    ],
  });

  const deptSummary = {
    id: "ctx_dept_sales",
    level: "department" as const,
    scopeId: "dept:7",
    departmentName: "Продажи",
    name: "Регламенты продаж",
    description: "Утверждённые скрипты и условия отдела продаж",
    isDefault: true,
    verified: true,
    expiresAt: FUTURE_EXPIRY,
    memberCount: 1,
    shareCount: 0,
    createdBy: "curator:1",
    updatedAt: NOW_ISO,
  };

  const companySummary = {
    id: "ctx_company_std",
    level: "company" as const,
    scopeId: "company:acme",
    name: "Стандарты компании",
    description: "Корпоративные регламенты",
    isDefault: true,
    verified: true,
    memberCount: 1,
    shareCount: 0,
    createdBy: "curator:1",
    updatedAt: NOW_ISO,
  };

  const ownSummary = {
    id: "ctx_own_sales",
    level: "space" as const,
    scopeId: `shared:${SPACE_SALES}`,
    spaceId: SPACE_SALES,
    name: "Заметки сделки",
    description: "Рабочие материалы",
    isDefault: false,
    verified: false,
    memberCount: 0,
    shareCount: 0,
    createdBy: USER,
    updatedAt: NOW_ISO,
  };

  gw.onRawMessage = (_sender, m, reply) => {
    const reqId = String(m.requestId ?? "");
    if (m.type === "threads.list") {
      const sid = String(m.spaceId);
      const threads =
        sid === SPACE_SALES
          ? [{ id: THREAD_SALES, spaceId: SPACE_SALES, title: "#условия", updatedAt: NOW_ISO, messageCount: 1 }]
          : [{ id: THREAD_EMPTY, spaceId: SPACE_EMPTY_DEPT, title: "#черновики", updatedAt: NOW_ISO, messageCount: 0 }];
      reply({ type: "threads.listing", requestId: reqId, spaceId: sid, threads });
      return;
    }
    if (m.type === "spaces.unread.sync") {
      reply({ type: "spaces.unread.snapshot", requestId: reqId, spaces: [] });
      return;
    }
    if (m.type === "contexts.active") {
      if (m.spaceId === SPACE_EMPTY_DEPT) {
        reply({
          type: "contexts.active.result",
          requestId: reqId,
          items: [
            {
              kind: "company",
              id: companySummary.id,
              contextId: companySummary.id,
              label: "Компания",
              level: "company",
              sourceScope: "company:acme",
              verified: true,
            },
          ],
          hasDepartmentContext: false,
          hasCompanyContext: true,
        });
        return;
      }
      reply({
        type: "contexts.active.result",
        requestId: reqId,
        items: [
          {
            kind: "department",
            id: deptSummary.id,
            contextId: deptSummary.id,
            label: "Продажи",
            level: "department",
            departmentName: "Продажи",
            sourceScope: "dept:7",
            verified: true,
            expiresAt: FUTURE_EXPIRY,
          },
          {
            kind: "company",
            id: companySummary.id,
            contextId: companySummary.id,
            label: "Компания",
            level: "company",
            sourceScope: "company:acme",
            verified: true,
          },
        ],
        hasDepartmentContext: true,
        hasCompanyContext: true,
      });
      return;
    }
    if (m.type === "contexts.list") {
      reply({
        type: "contexts.listing",
        requestId: reqId,
        contexts: [ownSummary, companySummary, deptSummary],
      });
      return;
    }
    if (m.type === "contexts.get") {
      if (m.contextId === deptSummary.id) {
        reply({
          type: "contexts.detail",
          requestId: reqId,
          context: {
            ...deptSummary,
            readOnly: true,
            members: [
              {
                refType: "file",
                refScope: "dept:7",
                refId: "docs/sales-playbook.docx",
                label: "Плейбук продаж.docx",
                addedBy: "curator:1",
                addedAt: NOW_ISO,
              },
            ],
          },
        });
        return;
      }
      if (m.contextId === companySummary.id) {
        reply({
          type: "contexts.detail",
          requestId: reqId,
          context: {
            ...companySummary,
            readOnly: true,
            members: [
              {
                refType: "file",
                refScope: "company:acme",
                refId: "docs/company-policy.pdf",
                label: "Корпоративный стандарт.pdf",
                addedBy: "curator:1",
                addedAt: NOW_ISO,
              },
            ],
          },
        });
        return;
      }
      reply({
        type: "contexts.detail",
        requestId: reqId,
        context: {
          ...ownSummary,
          readOnly: false,
          members: [],
          shares: [],
        },
      });
      return;
    }
    if (m.type === "context.blocks") {
      const filePath = String(m.path);
      blockRequests.push({
        path: filePath,
        ...(typeof m.spaceId === "string" ? { spaceId: m.spaceId } : {}),
        ...(typeof m.sourceScope === "string" ? { sourceScope: m.sourceScope } : {}),
      });
      if (filePath.endsWith(".docx")) {
        reply({
          type: "context.blocks.result",
          requestId: reqId,
          path: filePath,
          mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          verified: true,
          expiresAt: FUTURE_EXPIRY,
          blocks: [
            {
              blockIndex: 0,
              parentId: "doc-1",
              sectionPath: "Скидки и согласование",
              text: "Плейбук отдела продаж: скидка до 5% согласуется руководителем группы.",
              anchor: { kind: "doc", heading: "Скидки и согласование" },
            },
          ],
        });
        return;
      }
      reply({
        type: "context.blocks.result",
        requestId: reqId,
        path: filePath,
        mediaType: "application/pdf",
        totalPages: 2,
        verified: true,
        blocks: [
          {
            blockIndex: 0,
            parentId: "p1",
            sectionPath: "Введение",
            text: "Корпоративный стандарт компании ACME.",
            anchor: { kind: "pdf", page: 1 },
          },
          {
            blockIndex: 1,
            parentId: "p2",
            sectionPath: "Условия оплаты",
            text: "Стандартная отсрочка платежа — до 14 календарных дней.",
            anchor: { kind: "pdf", page: 2 },
          },
        ],
      });
      return;
    }
  };

  caFile = join(mkdtempSync(join(tmpdir(), "mb-ctx5-ca-")), "ca.pem");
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

test("Stage 5: adaptive Dept/Company chips, Verified/Outdated citations, cross-scope .docx & PDF in w-[60%], read-only org contexts tab, hidden empty dept, 0 dialogs & 0 CSP violations", async () => {
  // 1. Open SPACE_SALES -> thread #условия
  await t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_SALES}"]`).click();
  await expect(t.page.getByTestId("space-thread")).toBeVisible({ timeout: 10_000 });

  // Verify adaptive ContextBar with Department ("Продажи") & Company chips + Verified badges
  const contextBar = t.page.getByTestId("context-bar");
  await expect(contextBar.getByTestId("context-chip-department")).toBeVisible({ timeout: 10_000 });
  await expect(contextBar.getByTestId("context-chip-department")).toContainText("Продажи");
  await expect(contextBar.getByTestId("context-chip-department")).toContainText("Проверено");
  await expect(contextBar.getByTestId("context-chip-company")).toContainText("Компания");
  await expect(contextBar.getByTestId("context-chip-company")).toContainText("Проверено");
  expect((await contextBar.textContent()) ?? "").not.toMatch(ML_JARGON_RE);
  await expect(contextBar.locator("[style]")).toHaveCount(0);

  // 2. Click interactive Department chip ("Продажи") -> inline read-only source list, open cross-scope .docx in w-[60%]
  await contextBar.getByTestId("context-chip-department").click();
  const chipSources = contextBar.getByTestId("context-chip-sources");
  await expect(chipSources).toBeVisible({ timeout: 10_000 });
  await expect(chipSources).toContainText("Только чтение");
  await expect(chipSources).toContainText("Проверено");
  await expect(chipSources).toContainText("01.09.2099");
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);

  await chipSources.getByTestId("context-bar-source-file").click();
  const previewPane = t.page.getByTestId("file-preview-pane");
  await expect(previewPane).toBeVisible({ timeout: 10_000 });
  await expect(previewPane).toHaveClass(/w-\[60%\]/);
  await expect(previewPane.getByTestId("document-preview")).toContainText("Плейбук отдела продаж");
  await expect(previewPane).toContainText("Продажи");
  await expect(previewPane).toContainText("Проверено");
  await expect(previewPane.getByTestId("md-preview-open-external")).toHaveCount(0);
  await expect(previewPane.getByTestId("md-preview-save")).toHaveCount(0);
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(previewPane.locator("[style]")).toHaveCount(0);

  // Left chat pane stays visible and interactive while preview pane is open
  const threadInput = t.page.getByTestId("thread-input");
  await expect(threadInput).toBeVisible();
  await threadInput.fill("Уточним условия по плейбуку");
  await expect(threadInput).toHaveValue("Уточним условия по плейбуку");

  expect(blockRequests.some((r) => r.path === "docs/sales-playbook.docx" && r.sourceScope === "dept:7")).toBe(true);

  await t.page.getByTestId("md-preview-close").click();
  await expect(previewPane).toHaveCount(0);

  // 3. Verify assistant citations: [1] Company + Verified, [2] Outdated without Verified
  const agentMsg = t.page.getByTestId("thread-msg-agent").first();
  await expect(agentMsg).toBeVisible({ timeout: 10_000 });
  const cit1 = agentMsg.locator('[data-testid="citation-source-item"][data-citation-index="1"]');
  const cit2 = agentMsg.locator('[data-testid="citation-source-item"][data-citation-index="2"]');
  await expect(cit1).toContainText("Компания");
  await expect(cit1).toContainText("Проверено");
  await expect(cit2).toContainText("Продажи");
  await expect(cit2).toContainText("Устарело");
  await expect(cit2).not.toContainText("Проверено");

  // Click [1] -> opens Company PDF in 60% right split pane on page 2 with badges and without external/save buttons
  await cit1.click();
  await expect(previewPane).toBeVisible({ timeout: 10_000 });
  await expect(previewPane).toHaveClass(/w-\[60%\]/);
  await expect(previewPane).toHaveAttribute("data-preview-kind", "pdf");
  await expect(previewPane).toHaveAttribute("data-pdf-page", "2");
  await expect(previewPane).toContainText("Компания");
  await expect(previewPane).toContainText("Проверено");
  await expect(previewPane.getByTestId("md-preview-open-external")).toHaveCount(0);
  await expect(previewPane.getByTestId("md-preview-save")).toHaveCount(0);
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);

  await t.page.getByTestId("md-preview-close").click();
  await expect(previewPane).toHaveCount(0);

  // 4. Open Space «Контексты» tab -> read-only org contexts section with no mutation buttons & cross-scope .docx preview
  await t.page.getByTestId("space-tab-contexts").click();
  const orgSection = t.page.getByTestId("contexts-org-list");
  await expect(orgSection).toBeVisible({ timeout: 10_000 });
  await expect(orgSection).toContainText("Контексты компании и департаментов");
  await expect(orgSection.getByTestId("context-org-item")).toHaveCount(2);

  await orgSection.locator('[data-testid="context-org-item"][data-context-id="ctx_dept_sales"]').click();
  await expect(t.page.getByTestId("context-detail-name")).toHaveText("Регламенты продаж");
  await expect(t.page.getByTestId("context-share-btn")).toHaveCount(0);
  await expect(t.page.getByTestId("context-add-member-controls")).toHaveCount(0);
  await expect(t.page.getByTestId("context-member-remove")).toHaveCount(0);
  await expect(t.page.getByTestId("context-shares-section")).toHaveCount(0);

  await t.page.getByTestId("context-member-open-file").click();
  await expect(previewPane).toBeVisible({ timeout: 10_000 });
  await expect(previewPane).toHaveClass(/w-\[60%\]/);
  await expect(previewPane.getByTestId("document-preview")).toContainText("Плейбук отдела продаж");
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);
  await t.page.getByTestId("md-preview-close").click();
  await expect(previewPane).toHaveCount(0);

  // 5. Switch to SPACE_EMPTY_DEPT -> empty Department chip is hidden while Company chip remains visible
  await t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_EMPTY_DEPT}"]`).click();
  await expect(t.page.getByTestId("space-thread")).toBeVisible({ timeout: 10_000 });
  await expect(t.page.getByTestId("context-bar").getByTestId("context-chip-company")).toBeVisible({ timeout: 10_000 });
  await expect(t.page.getByTestId("context-bar").getByTestId("context-chip-department")).toHaveCount(0);

  // 6. Zero console errors and zero CSP violations across the entire Electron session
  const domCsp = await t.page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
  expect([...cspViolations, ...domCsp]).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
