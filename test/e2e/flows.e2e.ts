import { writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

let gw: MockGateway;
let cortex: MockCortex;
let t: LaunchedApp;
let caFile: string;
const USER = "user:42";
let deviceId = "";

const env = () => ({ MB_CORTEX_URL: cortex.url, MB_GATEWAY_URL: gw.url, MB_GATEWAY_CA_FILE: caFile, MB_E2E_BROWSER: "follow" });

test.beforeAll(async () => {
  gw = await startMockGateway();
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => {
    deviceId = s.deviceId;
    gw.addToken(token, s);
  };
  const dir = mkdtempSync(join(tmpdir(), "mb-ca-"));
  caFile = join(dir, "ca.pem");
  writeFileSync(caFile, gw.ca);
  t = await launchApp(env());
  t.page.on("pageerror", (e) => console.log("PAGEERROR", (e.stack ?? "").replace(/\n/g, " | ").slice(0, 900)));
  t.page.on("console", (m) => m.type() === "error" && console.log("CONSOLE", m.text().slice(0, 600)));
});
test.afterAll(async () => {
  await t?.app.close();
  await gw?.close();
  await cortex?.close();
});

const conn = (p: Page) => p.getByTestId("connection");

test("вход через SSO: экран входа, затем приложение на связи", async () => {
  await expect(t.page.getByTestId("login")).toBeVisible();
  await t.page.getByTestId("login-button").click();
  await expect(conn(t.page)).toHaveAttribute("data-state", "online");
  const hello = await gw.waitFor("client.hello");
  expect(hello.deviceId).toBe(deviceId);
});

test("direct: коллеги слева, черновик, ответ через колокольчик и возврат к Атласу", async () => {
  const page = t.page;
  const at = new Date().toISOString();
  const messages = [{ seq: 1, at, mine: false, text: "Успеешь к показу?" }];
  let seen = 0;
  const senders = new Set<string>();
  cortex.direct = (userId, command) => {
    senders.add(userId);
    switch (command.op) {
      case "list":
        return {
          org: 1,
          peers: [
            {
              id: "user:7",
              email: "test@example.test",
              name: "Ирина Павлова",
              department: "Продажи",
              avatar: null,
              at,
              seq: messages.length,
              seen,
              peerSeen: 0,
              unread: seen ? 0 : 1,
              first: seen ? null : 1,
              latest: 1,
              received: at,
            },
          ],
        };
      case "history":
        return { messages: messages.filter((m) => m.seq > Number(command.after ?? 0)), more: false };
      case "read":
        seen = Number(command.seq);
        return { seq: seen };
      case "send":
        messages.push({ seq: 2, at, mine: true, text: String(command.text) });
        return { seq: 2 };
    }
  };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByTestId("direct-contact")).toContainText("Ирина Павлова");
  await expect(page.getByTestId("sidebar").locator("nav").getByTestId("notice-bell")).toHaveCount(0);
  await expect(page.getByTestId("nav-settings")).toHaveCount(0);
  await page.getByTestId("notice-bell").click();
  await page.getByTestId("notice-inbox").getByText("Ирина Павлова").click();
  const chat = page.getByTestId("direct-chat");
  await expect(chat).toContainText("Успеешь к показу?");
  await chat.locator("textarea").fill("Конечно, @atlas!");
  await page.getByTestId("nav-dialog").click();
  await page.getByTestId("direct-contact").click();
  await expect(chat.locator("textarea")).toHaveValue("Конечно, @atlas!");
  await chat.locator("textarea").press("Enter");
  await expect(chat.getByText("Конечно, @atlas!")).toBeVisible();
  expect([...senders]).toEqual([USER]);
  expect(messages).toHaveLength(2);
  await page.getByTestId("nav-dialog").click();
  cortex.direct = undefined;
});

test("3.7: индикатор связи — «нет связи» при остановленном шлюзе и возврат в норму", async () => {
  await gw.stop();
  await expect(conn(t.page)).toHaveAttribute("data-state", /offline|connecting/);
  await expect(conn(t.page)).toHaveAttribute("data-state", "offline", { timeout: 15_000 });
  await expect(conn(t.page)).toContainText("Нет связи");
  await gw.start();
  await expect(conn(t.page)).toHaveAttribute("data-state", "online", { timeout: 40_000 });
});

test("conversation: Реплика без соединения — неотправленная реплика отмечается и повторяется вручную тем же clientMessageId", async () => {
  await gw.stop();
  await expect(conn(t.page)).not.toHaveAttribute("data-state", "online");
  await t.page.getByTestId("input").fill("Сколько болтов М8?");
  await t.page.getByTestId("send").click();
  const msg = t.page.getByTestId("msg-user").last();
  await expect(msg).toHaveAttribute("data-status", "failed");
  await gw.start();
  await expect(conn(t.page)).toHaveAttribute("data-state", "online", { timeout: 40_000 });
  await msg.getByTestId("retry").click();
  await expect(msg).toHaveAttribute("data-status", "sent");
  const um = await gw.waitFor("user.message");
  expect(um.text).toBe("Сколько болтов М8?");
  expect(gw.received.filter((r) => r.message.type === "user.message")).toHaveLength(1);
});

test("conversation: Инструмент выполняется; conversation: Инструмент завершился с ошибкой — потоковый ответ заменяется окончательным; индикация инструментов с обоими исходами", async () => {
  gw.publish(USER, { type: "tool.started", toolCallId: "tc1", tool: "erp.stock", summary: "Остатки на складе" });
  gw.publish(USER, { type: "tool.finished", toolCallId: "tc1", tool: "erp.stock", outcome: "ok" });
  gw.publish(USER, { type: "tool.started", toolCallId: "tc2", tool: "erp.price", summary: "Цены" });
  gw.publish(USER, { type: "tool.finished", toolCallId: "tc2", tool: "erp.price", outcome: "failed" });
  gw.publish(USER, { type: "assistant.delta", responseId: "r1", text: "Оста" });
  gw.publish(USER, { type: "assistant.delta", responseId: "r1", text: "ток" });
  const a = t.page.getByTestId("msg-assistant").last();
  await expect(a).toContainText("Остаток");
  gw.publish(USER, { type: "assistant.message", responseId: "r1", text: "Остаток: **140** шт." });
  await expect(a).toHaveAttribute("data-final", "true");
  await expect(a.locator("p")).toHaveText("Остаток: 140 шт.");
  await expect(a).toContainText("Атлас");
  const group = t.page.getByTestId("tool").filter({ hasText: "Остатки на складе" });
  await expect(group).toHaveAttribute("data-outcome", "failed");
  await group.click();
  const steps = t.page.getByTestId("tool-details").getByTestId("tool-step");
  await expect(steps).toHaveCount(2);
  await expect(steps.filter({ hasText: "erp.stock" })).toHaveAttribute("data-outcome", "ok");
  await expect(steps.filter({ hasText: "erp.price" })).toHaveAttribute("data-outcome", "failed");
  await group.click();
});

test("conversation: Пользователь отменяет задачу; conversation: Задача фермы завершилась — задача, её статус и отмена по кнопке — task.cancel", async () => {
  gw.publish(USER, { type: "task.update", taskId: "run/acme/po-1", kind: "agent_run", title: "Заказ поставщику", status: "running" });
  const task = t.page.getByTestId("task").last();
  await expect(task).toHaveAttribute("data-status", "running");
  await task.getByTestId("task-cancel").click();
  const c = await gw.waitFor("task.cancel");
  expect(c.taskId).toBe("run/acme/po-1");
  gw.publish(USER, { type: "task.update", taskId: "run/acme/po-1", kind: "agent_run", title: "Заказ поставщику", status: "cancelled" });
  await expect(task).toHaveAttribute("data-status", "cancelled");
  gw.publish(USER, { type: "notification", notificationId: "n1", title: "Заказ готов", body: "Черновик заказа создан" });
  await expect(t.page.getByTestId("notification").last()).toContainText("Заказ готов");
  gw.publish(USER, { type: "task.update", taskId: "run/acme/po-2", kind: "agent_run", title: "Сверка остатков", status: "running" });
  gw.publish(USER, { type: "task.update", taskId: "run/acme/po-2", kind: "agent_run", title: "Сверка остатков", status: "completed" });
  gw.publish(USER, { type: "notification", notificationId: "n2", title: "Сверка завершена", body: "Расхождений нет" });
  await expect(t.page.getByTestId("task").last()).toHaveAttribute("data-status", "completed");
  await expect(t.page.getByTestId("notification").last()).toContainText("Расхождений нет");
});

test("approvals: Запрос пришёл при открытом окне; approvals: Согласование вызова MCP-инструмента — окно согласования с фактическими аргументами и областью, решение уходит один раз", async () => {
  const winP = t.app.waitForEvent("window");
  gw.publish(USER, {
    type: "approval.request",
    requestId: "q1",
    tool: "mcp_erp_po_create",
    args: { supplier: "Ромашка", total: 120000 },
    runId: "run/acme/po-1",
    scope: "session",
  });
  const w = await winP;
  await expect(w.getByTestId("approval-tool")).toHaveText("mcp_erp_po_create");
  await expect(w.getByTestId("approval-args")).toContainText('"supplier": "Ромашка"');
  await expect(w.getByTestId("approval-scope")).toContainText("до конца этого запуска");
  await w.getByTestId("approval-approve").click();
  const d = await gw.waitFor("approval.decision");
  expect(d).toMatchObject({ requestId: "q1", decision: "approve" });
  await expect.poll(() => w.isClosed()).toBe(true);
  expect(gw.received.filter((r) => r.message.type === "approval.decision")).toHaveLength(1);
});

test("workspace-roots: Открыта первая папка; workspace-roots: Просмотр списка; approvals: Отправка без согласования; workspace-roots: Закрыта последняя папка — папка открывается системным диалогом, hello повторяется; отправка файла требует согласия, отказ — denied_by_user", async () => {
  const docs = mkdtempSync(join(tmpdir(), "mb-docs-"));
  mkdirSync(join(docs, "Договоры"));
  writeFileSync(join(docs, "Договоры", "contract.pdf"), "%PDF-1.4\n");
  await t.app.evaluate((_e, p) => void ((globalThis as unknown as { __mb: { nextPick?: string } }).__mb.nextPick = p), docs);
  await t.page.getByTestId("nav-folders").click();
  const hellos = () => gw.received.filter((r) => r.message.type === "client.hello").length;
  const before = hellos();
  await t.page.getByTestId("root-add").click();
  await expect(t.page.getByTestId("root")).toHaveCount(1);
  await expect(t.page.getByTestId("root")).toContainText(docs);
  await expect.poll(hellos).toBeGreaterThan(before);
  const hello = gw.received.filter((r) => r.message.type === "client.hello").at(-1)?.message as { roots: { id: string; path: string }[]; capabilities: string[] };
  expect(hello.roots[0]?.path).toBe(docs);
  expect(hello.capabilities).toContain("fs.upload");

  const rootId = hello.roots[0]?.id as string;
  const winP = t.app.waitForEvent("window");
  gw.deviceCall(deviceId, {
    callId: "up1",
    tool: "fs.upload",
    args: {
      root: rootId,
      path: "Договоры/contract.pdf",
      uploadUrl: "https://storage.invalid/put",
      targetPath: "inbox/contract.pdf",
      maxBytes: 1_000_000,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    },
    deadline: new Date(Date.now() + 25_000).toISOString(),
  });
  const w = await winP;
  await expect(w.getByTestId("approval-path")).toHaveText(join(docs, "Договоры", "contract.pdf"));
  await expect(w.getByTestId("approval-target")).toHaveText("inbox/contract.pdf");
  await w.getByTestId("approval-reject").click();
  const r = await gw.waitFor("device.result", (m) => m.callId === "up1");
  expect(r).toMatchObject({ ok: false, error: { code: "denied_by_user" } });

  await t.page.getByTestId("root-close").click();
  await expect(t.page.getByTestId("root")).toHaveCount(0);
  await expect.poll(() => (gw.received.filter((x) => x.message.type === "client.hello").at(-1)?.message as { roots: unknown[] }).roots.length).toBe(0);
  gw.deviceCall(deviceId, { callId: "ls1", tool: "fs.list", args: { root: rootId, path: "" }, deadline: new Date(Date.now() + 25_000).toISOString() });
  const after = await gw.waitFor("device.result", (m) => m.callId === "ls1");
  expect(after.ok).toBe(false);
});

test("local-access-security: Пользователь проверяет, что читал агент — экран журнала операций показывает отклонённый вызов", async () => {
  await t.page.getByTestId("nav-log").click();
  await expect(t.page.getByTestId("op").first()).toContainText("fs.list");
  await expect(t.page.getByTestId("opslog")).toContainText("отказ: denied_by_user");
});

test("approvals: Запрос пришёл при свёрнутом окне (5.4) — системное уведомление ОС о запросе", async () => {
  await t.app.evaluate(({ BrowserWindow, Notification }) => {
    const shown: string[] = [];
    (globalThis as unknown as { __notes: string[] }).__notes = shown;
    Notification.prototype.show = function (this: Notification) {
      shown.push(this.title);
    };
    BrowserWindow.getAllWindows()[0]?.hide();
  });
  const winP = t.app.waitForEvent("window");
  gw.publish(USER, { type: "approval.request", requestId: "q5", tool: "mcp_erp_po_create", args: { supplier: "Ромашка" }, runId: "run/acme/po-3", scope: "call" });
  const w = await winP;
  await expect.poll(() => t.app.evaluate(() => (globalThis as unknown as { __notes: string[] }).__notes)).toEqual(["Нужно согласование"]);
  await w.getByTestId("approval-reject").click();
  await gw.waitFor("approval.decision", (m) => m.requestId === "q5");
  await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.show());
});

test("notification-setup-wizard: подключение Gmail во внешнем браузере, номер WhatsApp кодом, пробное уведомление", async () => {
  // Mailbox sign-in URL goes to the system browser — the test intercepts it and completes sign-in itself.
  await t.app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __opened?: string[] }).__opened = opened;
    shell.openExternal = async (url: string) => void opened.push(url);
  });
  // Empty-chat prompt is verified by a component test; here the chat is already non-empty. No channel configured — the wizard prompts immediately.
  await t.page.getByTestId("user-settings").click();
  await t.page.getByTestId("nav-settings").click();
  await expect(t.page.getByTestId("wizard-choose")).toBeVisible();

  await t.page.getByTestId("pick-mail").click();
  await expect(t.page.getByTestId("provider-microsoft")).toBeDisabled();
  await t.page.getByTestId("provider-google").click();
  await expect(t.page.getByTestId("wizard-mail-wait")).toBeVisible();
  const opened = await t.app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []);
  expect(opened).toHaveLength(1);
  expect((await fetch(opened[0] as string)).status).toBe(200);
  await expect(t.page.getByTestId("done-title")).toContainText("Gmail", { timeout: 10_000 });
  await t.page.getByTestId("wizard-test").click();
  await expect(t.page.getByTestId("test-sent")).toContainText("ivan@gmail.com");
  expect(cortex.testNotifications).toBe(1);

  // WhatsApp: phone number -> 6-digit code (invalid first) -> done.
  await t.page.getByTestId("nav-dialog").click();
  await t.page.getByTestId("user-settings").click();
  await t.page.getByTestId("nav-settings").click();
  await t.page.getByTestId("wizard-change").click();
  await t.page.getByTestId("pick-whatsapp").click();
  await t.page.getByTestId("phone").fill("+48 512 345 678");
  await t.page.getByTestId("send-code").click();
  await expect(t.page.getByTestId("wizard-code")).toBeVisible();
  const code = cortex.lastCode as string;
  const wrong = code === "111111" ? "222222" : "111111";
  await t.page.getByTestId("otp-0").pressSequentially(wrong);
  await expect(t.page.getByTestId("settings-msg")).toContainText("Осталось попыток: 4");
  await t.page.getByTestId("otp-0").pressSequentially(code);
  await expect(t.page.getByTestId("done-title")).toContainText("WhatsApp");
  expect(cortex.users.get(USER)?.phone).toBe("+48512345678");
  expect(cortex.users.get(USER)?.channel).toBe("whatsapp");
});

test("conversation: Раскладка диалога — колонка шириной с поле ввода, реплика сотрудника у правого края, ответ у левого", async () => {
  await t.page.getByTestId("nav-dialog").click();
  gw.publish(USER, { type: "assistant.message", responseId: "layout-1", text: "Коротко." });
  await expect(t.page.getByTestId("msg-assistant").last()).toContainText("Коротко.");
  const col = await t.page.getByTestId("dialog-column").boundingBox();
  const input = await t.page.getByTestId("input").boundingBox();
  const user = await t.page.getByTestId("msg-user").last().boundingBox();
  const answer = await t.page.getByTestId("msg-assistant").last().boundingBox();
  if (!col || !input || !user || !answer) throw new Error("layout elements are not visible");
  // Column does not shrink to the short text width: it is at least as wide as the input field.
  expect(col.width).toBeGreaterThanOrEqual(input.width);
  expect(col.x + col.width - (user.x + user.width)).toBeLessThan(40);
  expect(answer.x - col.x).toBeLessThan(40);
});

test("conversation: автопрокрутка после отправки и во время потокового ответа", async () => {
  await t.page.getByTestId("nav-dialog").click();
  const feed = t.page.getByTestId("feed");
  const gap = () => feed.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  for (let i = 0; i < 55; i++) {
    gw.publish(USER, { type: "assistant.message", responseId: "scroll-" + i, text: "Строка " + i });
  }
  await expect(t.page.getByTestId("dialog-column")).toHaveAttribute("data-virtualized", "true");
  await expect.poll(gap).toBeLessThan(2);
  await feed.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(feed.getByText("Строка 0", { exact: true })).toBeVisible();
  await t.page.getByTestId("input").fill("Моё новое сообщение");
  await t.page.getByTestId("send").click();
  await expect(feed.getByText("Моё новое сообщение")).toBeInViewport({ ratio: 1 });
  await expect.poll(gap).toBeLessThan(2);
  gw.publish(USER, { type: "assistant.delta", responseId: "growing", text: "Первая часть" });
  await expect(feed.getByText("Первая часть")).toBeInViewport();
  gw.publish(USER, { type: "assistant.delta", responseId: "growing", text: " продолжение".repeat(240) + " конец" });
  await expect(feed).toContainText("конец");
  await expect.poll(gap).toBeLessThan(2);
});

test("3.6: сессия отозвана на шлюзе — экран входа с причиной, повторных подключений нет", async () => {
  await t.page.getByTestId("nav-dialog").click();
  const token = [...cortex.sessions.keys()].at(-1) as string;
  gw.revoke(token);
  await expect(t.page.getByTestId("login")).toBeVisible();
  await expect(t.page.getByTestId("login-reason")).toContainText("отозвана");
  const n = gw.received.length;
  await t.page.waitForTimeout(1500);
  expect(gw.received.length).toBe(n);
});
