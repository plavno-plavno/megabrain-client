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
const selections: Record<string, unknown>[] = [];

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

  const sourceId = "external_chat/9f2c86ca-2b24-40f4-985c-8c2c29d852aa/server:1";
  gw.publishThread(SPACE_ID, THREAD_ID, {
    type: "assistant.message",
    responseId: "telegram-test",
    author: { kind: "agent", id: "harness", name: "Оркестратор" },
    text: "Подтверждено [1].",
    citations: [
      {
        index: 1,
        citationId: "tg1",
        sourceId,
        scope: "shared:" + SPACE_ID,
        spaceId: SPACE_ID,
        title: "Telegram",
        snippet: "Срок",
        anchor: { kind: "message", messageId: sourceId },
      },
    ],
  });
  let polls = 0;
  gw.onConnector = (c, space) => {
    if (c.op === "list") return { policy: { account: true, bot: true }, sources: [] };
    if (c.op === "begin") return { id: c.mode, expires: Date.now() + 60000, historyDays: 30 };
    if (c.op === "status")
      return c.id === "bot" ? { stage: "confirm", chat: -45, title: "Группа" } : polls++ === 0 ? { stage: "qr", link: "tg://login?token=synthetic" } : { stage: "ready" };
    if (c.op === "chats") return { chats: [{ id: -23, title: "Отгрузка" }] };
    if (c.op === "fragment" && space === SPACE_ID && c.sourceId === sourceId)
      return { title: "Группа", text: "Срок 20 мая", media: { name: "Акт.txt", kind: "document", mime: "text/plain" } };
    if (c.op === "confirm" || c.op === "select") selections.push(c);
    return {};
  };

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

test("Telegram account, bot and inline citation in Electron", async () => {
  const { page } = t;
  await page.getByText("Telegram · Личные источники").click();
  await page.getByText("Аккаунт по QR").click();
  await expect(page.getByText(/Сканируйте код/)).toBeVisible();
  await page.getByText(/Отгрузка/).click();
  await page.getByRole("spinbutton").fill("15");
  await page.getByText("Документы", { exact: true }).click();
  await page.getByText("Подтвердить подключение").click();
  await page.getByText("Бот в группе").click();
  await expect(page.getByText(/Подтвердите группу/)).toBeVisible();
  await page.getByText("Подтвердить подключение").click();
  await expect.poll(() => selections.length).toBe(2);
  expect(selections).toMatchObject([
    { op: "select", chats: [-23], days: 15, media: ["document"] },
    { op: "confirm", chat: -45, media: [] },
  ]);
  await page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_ID}"]`).click();
  await page.getByTestId("citation-chip").first().click();
  const pane = page.getByTestId("telegram-preview");
  await expect(pane).toContainText("Акт.txt");
  await expect(pane).toContainText("Срок 20 мая");
  const parent = (await page.getByTestId("space-thread").boundingBox())!;
  const right = (await pane.boundingBox())!;
  expect(right.width / parent.width).toBeCloseTo(0.6, 2);
  expect(right.x).toBeCloseTo(parent.x + parent.width * 0.4, 0);
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  const input = page.getByTestId("thread-input");
  await input.fill("Проверено");
  await pane.getByText("Закрыть").click();
  await expect(pane).toHaveCount(0);
  await expect(input).toHaveValue("Проверено");
  expect(cspViolations).toEqual([]);
});
