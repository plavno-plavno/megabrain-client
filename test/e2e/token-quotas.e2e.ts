import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { QuotaExceededDetail, UserQuotaSnapshot } from "../../src/shared/quotas.js";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const USER = "user:42";
const SPACE_ID = "spc_sales";
const THREAD_ID = "thr_q4";

function makeQuotaSnapshot(opts: {
  sessionUsed?: number;
  sessionLimit?: number;
  weeklyUsed?: number;
  weeklyLimit?: number;
  deptUsed?: number;
  deptLimit?: number;
  blocked?: boolean;
  blockedBy?: QuotaExceededDetail | null;
} = {}): UserQuotaSnapshot {
  const sLimit = opts.sessionLimit ?? 1_000_000;
  const sUsed = opts.sessionUsed ?? 650_000;
  const wLimit = opts.weeklyLimit ?? 10_000_000;
  const wUsed = opts.weeklyUsed ?? 2_800_000;
  const dLimit = opts.deptLimit ?? 50_000_000;
  const dUsed = opts.deptUsed ?? 21_000_000;
  const resetsAt = new Date(Date.now() + 3_600_000).toISOString();
  const weekReset = new Date(Date.now() + 3 * 86_400_000).toISOString();
  return {
    sessionWindowHours: 5,
    timezone: "UTC",
    session: {
      window: "session",
      limit: sLimit,
      bonus: 0,
      effectiveLimit: sLimit,
      used: sUsed,
      remaining: Math.max(0, sLimit - sUsed),
      percent: Math.min(100, Math.round((sUsed / sLimit) * 100)),
      windowStart: new Date(Date.now() - 3_600_000).toISOString(),
      resetsAt,
      exhausted: sUsed >= sLimit,
    },
    weekly: {
      window: "weekly",
      limit: wLimit,
      bonus: 0,
      effectiveLimit: wLimit,
      used: wUsed,
      remaining: Math.max(0, wLimit - wUsed),
      percent: Math.min(100, Math.round((wUsed / wLimit) * 100)),
      windowStart: new Date(Date.now() - 2 * 86_400_000).toISOString(),
      resetsAt: weekReset,
      exhausted: wUsed >= wLimit,
    },
    department: {
      departmentId: 7,
      departmentName: "Отдел продаж",
      session: {
        window: "session",
        limit: null,
        bonus: 0,
        effectiveLimit: null,
        used: 0,
        remaining: null,
        percent: null,
        windowStart: null,
        resetsAt: null,
        exhausted: false,
      },
      weekly: {
        window: "weekly",
        limit: dLimit,
        bonus: 0,
        effectiveLimit: dLimit,
        used: dUsed,
        remaining: Math.max(0, dLimit - dUsed),
        percent: Math.min(100, Math.round((dUsed / dLimit) * 100)),
        windowStart: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        resetsAt: weekReset,
        exhausted: dUsed >= dLimit,
      },
    },
    tenant: null,
    blocked: opts.blocked ?? false,
    blockedBy: opts.blockedBy ?? null,
  };
}

let gw: MockGateway;
let cortex: MockCortex;
let t: LaunchedApp;
let caFile: string;
const cspViolations: string[] = [];

test.beforeAll(async () => {
  gw = await startMockGateway();
  cortex = await startMockCortex();
  cortex.quotas.set(USER, makeQuotaSnapshot());
  cortex.spaces.set(SPACE_ID, {
    id: SPACE_ID,
    slug: "sales",
    title: "Отдел продаж",
    status: "active",
    members: [{ userId: USER, email: "user42@example.com", name: "Иван", role: "owner" }],
    agents: [{ agentId: "sales-report", title: "Аналитик продаж", status: "active", currentVersion: 2 }],
    connections: [],
  });
  gw.onRawMessage = (_sender, m, reply) => {
    if (m.type === "threads.list" && m.spaceId === SPACE_ID) {
      reply({
        type: "threads.listing",
        requestId: m.requestId,
        spaceId: SPACE_ID,
        threads: [{ id: THREAD_ID, spaceId: SPACE_ID, title: "Q4 Отчёт", messageCount: 0, updatedAt: new Date().toISOString() }],
      });
    } else if (m.type === "spaces.unread.sync") {
      reply({ type: "spaces.unread.snapshot", requestId: m.requestId, spaces: [] });
    }
  };
  cortex.onSession = (token, s) => {
    gw.addToken(token, s);
  };
  const dir = mkdtempSync(join(tmpdir(), "mb-quota-ca-"));
  caFile = join(dir, "ca.pem");
  writeFileSync(caFile, gw.ca);
  t = await launchApp({
    MB_CORTEX_URL: cortex.url,
    MB_GATEWAY_URL: gw.url,
    MB_GATEWAY_CA_FILE: caFile,
    MB_E2E_BROWSER: "follow",
  });
  t.page.on("console", (m) => {
    if (m.type() === "error" && /content security policy|csp/i.test(m.text())) {
      cspViolations.push(m.text());
    }
  });
  await t.page.evaluate(() => {
    (window as unknown as { __cspViolations?: string[] }).__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __cspViolations?: string[] }).__cspViolations?.push(`${e.violatedDirective}:${e.blockedURI}`);
    });
  });

  await t.page.getByTestId("login-button").click();
  await expect(t.page.getByTestId("connection")).toHaveAttribute("data-state", "online");
});

test.afterAll(async () => {
  await t?.app.close();
  await gw?.close();
  await cortex?.close();
});

test("индикатор квот, поповер (без inline style), предупреждение >=80% и обновление", async () => {
  const indicator = t.page.getByTestId("quota-indicator");
  await expect(indicator).toBeVisible();
  await expect(indicator).toHaveAttribute("data-percent", "65");
  await expect(indicator).toHaveAttribute("data-tone", "ok");

  await indicator.click();
  const popover = t.page.getByTestId("quota-popover");
  await expect(popover).toBeVisible();
  await expect(popover.getByTestId("quota-row-session")).toContainText("65%");
  await expect(popover.getByTestId("quota-row-weekly")).toContainText("28%");
  await expect(popover.getByTestId("quota-row-department")).toContainText("Отдел продаж");
  await expect(popover.getByTestId("quota-row-department")).toContainText("42%");

  // Confirm 0 inline style attributes inside the quota indicator and popover.
  const inlineStyles = await popover.locator("[style]").count();
  expect(inlineStyles).toBe(0);

  // Update snapshot to 85% and click Refresh -> warning state.
  cortex.quotas.set(USER, makeQuotaSnapshot({ sessionUsed: 850_000 }));
  await popover.getByTestId("quota-refresh").click();
  await expect(indicator).toHaveAttribute("data-percent", "85");
  await expect(indicator).toHaveAttribute("data-tone", "warn");
  await indicator.click();
  await expect(popover).toBeHidden();
});

test("жёсткий стоп в личном чате блокирует композер и снимается кнопкой «Проверить статус»", async () => {
  const resetsAt = new Date(Date.now() + 7_200_000).toISOString();
  const detail: QuotaExceededDetail = {
    scope: "user",
    window: "session",
    limit: 1_000_000,
    used: 1_000_000,
    remaining: 0,
    resetsAt,
  };
  cortex.quotas.set(USER, makeQuotaSnapshot({ sessionUsed: 1_000_000, blocked: true, blockedBy: detail }));
  gw.publishQuotaExceeded(USER, detail, { runId: "run/acme/q-personal" });

  await expect(t.page.getByTestId("quota-exceeded-card")).toBeVisible();
  await expect(t.page.getByTestId("quota-lock-banner")).toBeVisible();

  await t.page.getByTestId("input").fill("Пробуем отправить сообщение");
  await expect(t.page.getByTestId("send")).toBeDisabled();

  // Admin resets window -> click "Проверить статус" -> unlocks composer immediately.
  cortex.quotas.set(USER, makeQuotaSnapshot({ sessionUsed: 0, blocked: false, blockedBy: null }));
  await t.page.getByTestId("quota-lock-check").click();
  await expect(t.page.getByTestId("quota-lock-banner")).toBeHidden();
  await expect(t.page.getByTestId("send")).toBeEnabled();
});

test("жёсткий стоп по бюджету отдела в Space-треде и авторазблокировка после resetsAt без нарушений CSP", async () => {
  await t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_ID}"]`).click();
  await expect(t.page.getByTestId("space-thread")).toBeVisible();

  // Short resetsAt (~1.2s) to verify automatic timer-driven unlock via quotas.get.
  const resetsAt = new Date(Date.now() + 1_200).toISOString();
  const detail: QuotaExceededDetail = {
    scope: "department",
    window: "weekly",
    limit: 50_000_000,
    used: 50_000_000,
    remaining: 0,
    resetsAt,
    departmentName: "Отдел продаж",
  };
  cortex.quotas.set(USER, makeQuotaSnapshot({ deptUsed: 50_000_000, blocked: true, blockedBy: detail }));
  gw.publishQuotaExceeded(USER, detail, { spaceId: SPACE_ID, threadId: THREAD_ID, runId: "run/acme/q-space" });

  const card = t.page.getByTestId("quota-exceeded-card");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Отдел продаж");
  await expect(card).toContainText("Недельный лимит");

  const banner = t.page.getByTestId("quota-lock-banner");
  await expect(banner).toBeVisible();
  await t.page.getByTestId("thread-input").fill("Привет коллеги");
  await expect(t.page.getByTestId("thread-send")).toBeDisabled();

  // Switch mock Cortex to unblocked before the resetsAt timer fires.
  cortex.quotas.set(USER, makeQuotaSnapshot({ deptUsed: 0, blocked: false, blockedBy: null }));
  await expect(banner).toBeHidden({ timeout: 10_000 });
  await expect(t.page.getByTestId("thread-send")).toBeEnabled();

  const domCsp = await t.page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? []);
  expect(domCsp).toEqual([]);
  expect(cspViolations).toEqual([]);
});
