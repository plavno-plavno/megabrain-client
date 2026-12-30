import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

let gw: MockGateway;
let cortex: MockCortex;
let fileServer: Server;
let fileServerUrl: string;
let t: LaunchedApp;
let caFile: string;
let createdSpaceId = "";
let createdThreadId = "";
let threadSeq = 0;

interface ThreadItem {
  id: string;
  spaceId: string;
  title: string;
  updatedAt: string;
  messageCount: number;
}
interface SpaceFileItem {
  originThreadId?: string;
  path: string;
  size: number;
  mediaType: string;
  createdAt: string;
  author: { user: string; agent?: string };
}

const spaceThreads = new Map<string, ThreadItem[]>();
const spaceFiles = new Map<string, SpaceFileItem[]>();
const pendingUploads = new Map<string, { spaceId: string; path: string }>();

test.beforeAll(async () => {
  fileServer = createServer((req, res) => {
    if (req.method === "PUT") {
      req.resume();
      req.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end("{}"));
      return;
    }
    if (req.method === "GET") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end("report-content");
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => fileServer.listen(0, "127.0.0.1", r));
  fileServerUrl = `http://127.0.0.1:${(fileServer.address() as AddressInfo).port}`;

  gw = await startMockGateway();
  cortex = await startMockCortex();
  cortex.users.get("user:42")!.policy.uploadFileTypes.push("md", "png");
  cortex.onSession = (token, s) => gw.addToken(token, s);

  gw.onRawMessage = (_sender, m, reply) => {
    const type = m.type;
    if (type === "threads.list") {
      const spaceId = String(m.spaceId ?? "");
      reply({ type: "threads.listing", requestId: m.requestId, spaceId, threads: spaceThreads.get(spaceId) ?? [] });
      return;
    }
    if (type === "threads.create") {
      const spaceId = String(m.spaceId ?? "");
      const thread: ThreadItem = {
        id: `th_${++threadSeq}`,
        spaceId,
        title: String(m.title ?? "Общий"),
        updatedAt: new Date().toISOString(),
        messageCount: 0,
      };
      const list = spaceThreads.get(spaceId) ?? [];
      list.push(thread);
      spaceThreads.set(spaceId, list);
      reply({ type: "thread.created", requestId: m.requestId, thread });
      return;
    }
    if (type === "files.list" && m.spaceId) {
      const sid = String(m.spaceId);
      const prefix = typeof m.prefix === "string" ? m.prefix : "";
      const list = (spaceFiles.get(sid) ?? []).filter((f) => !prefix || f.path.startsWith(prefix));
      reply({ type: "files.listing", requestId: m.requestId, files: list });
      return;
    }
    if (type === "files.upload" && m.spaceId) {
      const sid = String(m.spaceId);
      const uploadId = `u_${++threadSeq}`;
      const path = `inbox/${String(m.name ?? "file.txt")}`;
      pendingUploads.set(uploadId, { spaceId: sid, path });
      reply({
        type: "files.upload.ready",
        requestId: m.requestId,
        uploadId,
        url: `${fileServerUrl}/put`,
        targetPath: path,
        expiresAt: "2099-01-01T00:00:00.000Z",
        maxBytes: 1_000_000,
      });
      return;
    }
    if (type === "files.upload.confirm" && m.spaceId) {
      const meta = pendingUploads.get(String(m.uploadId ?? "")) ?? { spaceId: String(m.spaceId), path: "inbox/note.txt" };
      const file: SpaceFileItem = {
        path: meta.path,
        size: Number(m.size ?? 1),
        mediaType: "text/plain",
        createdAt: new Date().toISOString(),
        author: { user: "Elena" },
      };
      const list = spaceFiles.get(meta.spaceId) ?? [];
      list.push(file);
      spaceFiles.set(meta.spaceId, list);
      reply({ type: "files.uploaded", requestId: m.requestId, file });
      return;
    }
    if (type === "files.download" && m.spaceId) {
      reply({ type: "files.download.ready", requestId: m.requestId, url: `${fileServerUrl}/get`, expiresAt: "2099-01-01T00:00:00.000Z" });
      return;
    }
    if (type === "files.delete" && m.spaceId) {
      const sid = String(m.spaceId);
      const targetPath = String(m.path ?? "");
      spaceFiles.set(
        sid,
        (spaceFiles.get(sid) ?? []).filter((f) => f.path !== targetPath),
      );
      reply({ type: "files.deleted", requestId: m.requestId, path: targetPath });
    }
  };

  const dir = mkdtempSync(join(tmpdir(), "mb-sp-ca-"));
  caFile = join(dir, "ca.pem");
  writeFileSync(caFile, gw.ca);
  t = await launchApp({
    MB_CORTEX_URL: cortex.url,
    MB_GATEWAY_URL: gw.url,
    MB_GATEWAY_CA_FILE: caFile,
    MB_E2E_BROWSER: "follow",
  });
});

test.afterAll(async () => {
  await t?.app.close();
  await gw?.close();
  await cortex?.close();
  await new Promise<void>((r) => fileServer?.close(() => r()));
});

test("e2e-spaces-1: вход, создание пространства, реестр и тред", async () => {
  await expect(t.page.getByTestId("login")).toBeVisible();
  await t.page.getByTestId("login-button").click();
  await expect(t.page.getByTestId("connection")).toHaveAttribute("data-state", "online");
  await expect(t.page.getByTestId("spaces-nav")).toBeVisible();

  await t.page.getByTestId("space-create-btn").click();
  await expect(t.page.getByTestId("create-space-modal")).toBeVisible();
  await t.page.getByTestId("create-space-title").fill("Q4 Launch: Romashka");
  await t.page.getByTestId("create-space-description").fill("Совместное пространство");
  await t.page.getByTestId("create-space-submit").click();

  await expect(t.page.getByTestId("space-title")).toHaveText("Q4 Launch: Romashka");
  createdSpaceId = (await t.page.getByTestId("space-workspace").getAttribute("data-space-id")) ?? "";
  expect(createdSpaceId).toBeTruthy();

  // Bind the agent and MCP to the created space and refresh the space card.
  const sp = cortex.spaces.get(createdSpaceId);
  if (!sp) throw new Error("created space missing in mock-cortex");
  sp.members.push({ userId: "user:7", name: "Дмитрий Иванов", role: "editor", departmentId: 1, departmentPath: "Минск / Продажи" });
  sp.agents.push({ agentId: "sales-report", title: "Sales Report", status: "active", currentVersion: 2 });
  sp.connections.push({ connectionId: "mcp_erp", title: "ERP", kind: "mcp", status: "open", requiresApproval: true });

  await t.page.getByTestId("thread-create-title").fill("Запуск Romashka");
  await t.page.getByTestId("thread-create-submit").click();
  await expect(t.page.getByTestId("thread-title")).toHaveText("Запуск Romashka");

  const sub = await gw.waitForRaw("space.subscribe", (m) => m.spaceId === createdSpaceId);
  createdThreadId = String(sub.threadId);
  expect(createdThreadId).toBeTruthy();

  // Re-enter the space to load the updated agent/MCP roster.
  await t.page.getByTestId("nav-dialog").click();
  await t.page.locator(`[data-testid="space-nav-item"][data-space-id="${createdSpaceId}"]`).click();
  await expect(t.page.getByTestId("space-title")).toHaveText("Q4 Launch: Romashka");
  await t.page.getByTestId("space-tab-roster").click();
  await expect(t.page.getByTestId("roster-agent")).toContainText("@sales-report");
  await expect(t.page.getByTestId("roster-connection")).toContainText("ERP");
  await t.page.getByTestId("space-tab-threads").click();
});

test("e2e-spaces-2: переписка без агента, @sales-report и карточка артефакта", async () => {
  const input = t.page.getByTestId("thread-input");
  await input.fill("Коллеги, начнём обсуждение");
  await t.page.getByTestId("thread-send").click();

  const plainMsg = await gw.waitForRaw("user.message", (m) => m.spaceId === createdSpaceId && m.text === "Коллеги, начнём обсуждение");
  expect(plainMsg).not.toHaveProperty("mentions");

  gw.publishThread(createdSpaceId, createdThreadId, {
    type: "thread.message",
    messageId: "m-col-1",
    text: "Да, готов к ревью!",
    author: { kind: "user", id: "user:7", name: "Дмитрий", role: "editor" },
  });
  await expect(t.page.getByTestId("space-thread-feed")).toContainText("Дмитрий");
  await expect(t.page.getByTestId("space-thread-feed")).toContainText("Да, готов к ревью!");

  await expect(t.page.getByTestId("agent-recipients")).toHaveCount(0);
  gw.publishThread(createdSpaceId, createdThreadId, {
    type: "thread.message", messageId: "to-atlas", ts: new Date().toISOString(), text: "Проверь документ", addressedAgentIds: ["harness"],
    author: { kind: "user", id: "user:7", name: "Дмитрий", role: "editor" },
  });
  await expect(t.page.getByTestId("agent-recipients")).toContainText("Атлас");
  await expect(t.page.getByTestId("agent-recipients").locator("img")).toHaveAttribute("src", "/media/atlas-avatar.webp");
  const row = t.page.locator('[data-message-id="to-atlas"]');
  const actions = row.locator(".message-actions");
  await t.page.mouse.move(0, 0);
  await expect(actions).toHaveCSS("opacity", "0");
  const before = await row.evaluate(el => (el as HTMLElement).offsetHeight);
  await row.locator("p").first().hover();
  await expect(actions).toHaveCSS("opacity", "1");
  expect(await row.evaluate(el => (el as HTMLElement).offsetHeight)).toBe(before);
  const time = await row.locator("time").boundingBox();
  const bar = await actions.boundingBox();
  if (!time || !bar) throw new Error("Missing message controls");
  expect(Math.abs(bar.y + bar.height / 2 - time.y - time.height / 2)).toBeLessThan(2);
  await row.getByTitle("Реакции").click();
  await row.getByRole("button", { name: "❤️" }).click();
  const reaction = await gw.waitForRaw("conversations.action", m => (m.action as {op?:string})?.op === "react");
  expect(reaction.action).toMatchObject({messageId: "to-atlas", emoji: "❤️"});
  gw.sendToUser("user:42", {type: "conversations.result", requestId: reaction.requestId});
  gw.publishThread(createdSpaceId, createdThreadId, {
    type: "message.reactions", messageId: "to-atlas",
    reactions: { version: 1, items: [{ actor: "agent:harness", name: "Атлас", emoji: "👍" }] },
  });
  await expect(row.getByTestId("reactions")).toContainText("Атлас");
  const feed = t.page.getByTestId("space-thread-feed");
  const gap = () => feed.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight);
  const incoming = (id: string) => gw.publishThread(createdSpaceId, createdThreadId, {
    type: "thread.message", messageId: id, text: "Обсуждение ".repeat(160),
    author: { kind: "user", id: "user:7", name: "Дмитрий", role: "editor" },
  });
  incoming("long");
  await expect(feed).toContainText("Обсуждение");
  await expect.poll(gap).toBeLessThan(2);
  await feed.evaluate(el => { el.scrollTop = 0; });
  await expect.poll(gap).toBeGreaterThan(100);
  await t.page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  incoming("below");
  await expect(feed.locator('[data-message-id="below"]')).toBeAttached();
  await expect(t.page.getByTestId("jump-to-bottom")).toBeVisible();
  await expect.poll(gap).toBeGreaterThan(100);
  await input.fill("Ответ из истории");
  await t.page.getByTestId("thread-send").click();
  await expect(feed.getByText("Ответ из истории")).toBeInViewport({ ratio: 1 });
  await expect.poll(gap).toBeLessThan(2);
  await input.fill("@Атл");
  await t.page.getByTestId("mention-option").click();
  await expect(input).toHaveValue("@Атлас ");

  await input.fill("Привет @sal");
  await expect(t.page.getByTestId("mention-popover")).toBeVisible();
  await t.page.getByTestId("mention-option").first().click();
  await expect(input).toHaveValue("Привет @sales-report ");
  await input.fill("Привет @sales-report сделай сводку");
  await t.page.getByTestId("thread-send").click();

  const agentMsg = await gw.waitForRaw("user.message", (m) => m.spaceId === createdSpaceId && Array.isArray(m.mentions));
  expect(agentMsg.mentions).toEqual(["agent:sales-report"]);

  gw.publishThread(createdSpaceId, createdThreadId, { type: "tool.started", toolCallId: "tc-sp-1", tool: "erp.sales", summary: "Сбор данных" });
  gw.publishThread(createdSpaceId, createdThreadId, {
    type: "tool.finished",
    toolCallId: "tc-sp-1",
    tool: "erp.sales",
    outcome: "ok",
    artifact: { path: "artifacts/r/romashka-q3.md", title: "Сводка Romashka", mediaType: "text/markdown" },
  });
  gw.publishThread(createdSpaceId, createdThreadId, {
    type: "assistant.message",
    responseId: "resp-sp-1",
    text: "Сводка готова.",
    author: { kind: "agent", id: "sales-report", name: "Sales Report", agentVersion: 2 },
  });

  await expect(t.page.getByTestId("agent-author")).toContainText("Sales Report");
  await expect(t.page.getByTestId("agent-version")).toContainText("v2");
  gw.publishThread(createdSpaceId, createdThreadId, {
    type: "message.reactions", messageId: "resp-sp-1",
    reactions: { version: 1, items: [{ actor: "user:7", name: "Дмитрий", emoji: "🔥" }] },
  });
  await expect(feed.locator('[data-message-id="resp-sp-1"]').getByTestId("reactions")).toContainText("Дмитрий");
  await expect(t.page.getByTestId("artifact")).toContainText("Сводка Romashka");
});

test("e2e-spaces-3: файлы пространства с авторством, загрузка и удаление с подтверждением", async () => {
  spaceFiles.set(createdSpaceId, [
    {
      path: "inbox/romashka-brief.pdf",
      size: 2048,
      mediaType: "application/pdf",
      createdAt: "2026-12-10T10:00:00.000Z",
      author: { user: "Дмитрий", agent: "sales-report" },
    },
  ]);

  await t.page.getByTestId("space-tab-files").click();
  await expect(t.page.getByTestId("file-author-user")).toContainText("Дмитрий");
  await expect(t.page.getByTestId("file-author-agent")).toContainText("sales-report");

  const tempDir = mkdtempSync(join(tmpdir(), "mb-e2e-up-"));
  const txtPath = join(tempDir, "notes.txt");
  writeFileSync(txtPath, "hello romashka");
  await t.app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
  }, txtPath);

  await t.page.getByTestId("space-upload").click();
  const upConfirm = await gw.waitForRaw("files.upload.confirm", (m) => m.spaceId === createdSpaceId);
  expect(upConfirm.spaceId).toBe(createdSpaceId);
  await expect(t.page.getByTestId("space-file")).toHaveCount(2);

  await t.page.getByTestId("space-file").filter({ hasText: "notes.txt" }).getByTestId("space-delete").click();
  await t.page.getByTestId("space-delete-yes").click();
  const delReq = await gw.waitForRaw("files.delete", (m) => m.spaceId === createdSpaceId && m.path === "inbox/notes.txt");
  expect(delReq.spaceId).toBe(createdSpaceId);
  await expect(t.page.getByTestId("space-file")).toHaveCount(1);
});

test("e2e-spaces-4: окно согласования с контекстом пространства и проверкой длинных названий", async () => {
  await t.page.getByTestId("space-tab-threads").click();
  const winP = t.app.waitForEvent("window");
  gw.publishThread(createdSpaceId, createdThreadId, {
    type: "approval.request",
    requestId: "apr-e2e-1",
    tool: "mcp_erp_po_create",
    args: { account: "Romashka", limit: 50000 },
    runId: "run_e2e_1",
    scope: "call",
    spaceId: createdSpaceId,
    threadId: createdThreadId,
    initiatedBy: "Дмитрий",
  });
  const w = await winP;
  await expect(w.getByTestId("approval-space")).toHaveText("Q4 Launch: Romashka");
  await expect(w.getByTestId("approval-thread")).toHaveText("Запуск Romashka");
  await expect(w.getByTestId("approval-initiator")).toHaveText("Дмитрий");
  await expect(w.getByTestId("approval-tool")).toHaveText("mcp_erp_po_create");
  await expect(w.getByTestId("approval-args")).toContainText('"account": "Romashka"');
  await w.getByTestId("approval-approve").click();
  const decision = await gw.waitFor("approval.decision", (m) => m.requestId === "apr-e2e-1");
  expect(decision.decision).toBe("approve");
  await expect.poll(() => w.isClosed()).toBe(true);

  // Manual check #1: verify wrapping and no button clipping on long (>80 chars) names.
  const longSpaceTitle = "Очень длинное название совместного пространства Q4 Key Account Launch для визуальной проверки переноса строк";
  const longThreadTitle = "Очень длинный заголовок обсуждения ключевой сделки и согласования параметров поставки";
  const winP2 = t.app.waitForEvent("window");
  gw.sendToUser("user:42", {
    type: "approval.request",
    cursor: "c-long-1",
    requestId: "apr-e2e-long",
    tool: "mcp_erp_po_create",
    args: { account: "Romashka" },
    runId: "run_e2e_long",
    scope: "call",
    spaceId: "spc_long_check",
    spaceTitle: longSpaceTitle,
    threadId: "th_long_check",
    threadTitle: longThreadTitle,
    initiatedBy: "Дмитрий Соколов-Александровский",
  });
  const w2 = await winP2;
  await expect(w2.getByTestId("approval-space")).toHaveText(longSpaceTitle);
  // The window follows the desktop font scale. Check the actual visible area for both actions.
  await expect(w2.getByTestId("approval-space")).toBeVisible();
  await expect(w2.getByTestId("approval-approve")).toBeInViewport({ ratio: 1 });
  await expect(w2.getByTestId("approval-reject")).toBeInViewport({ ratio: 1 });
  await w2.getByTestId("approval-reject").click();
  await gw.waitFor("approval.decision", (m) => m.requestId === "apr-e2e-long");
  await expect.poll(() => w2.isClosed()).toBe(true);
});

test("e2e-spaces-5: режим только чтения для роли viewer", async () => {
  const viewerSpaceId = "spc_viewer_ro";
  cortex.spaces.set(viewerSpaceId, {
    id: viewerSpaceId,
    slug: "viewer-ro",
    title: "Read Only Space",
    description: "Наблюдение",
    status: "active",
    members: [
      { userId: "user:42", email: "user42@example.com", role: "viewer", departmentId: null },
      { userId: "user:7", name: "Дмитрий Иванов", role: "editor", departmentId: 1, departmentPath: "Минск / Продажи" },
      { userId: "user:9", name: "Анна Смирнова", role: "editor", departmentId: 2, departmentPath: "Москва / Продажи" },
    ],
    agents: [{ agentId: "sales-report", title: "Sales Report", status: "active", currentVersion: 1 }],
    connections: [],
  });
  spaceThreads.set(viewerSpaceId, [{ id: "th_ro_1", spaceId: viewerSpaceId, title: "Чтение", updatedAt: "2026-12-10T10:00:00.000Z", messageCount: 0 }]);
  spaceFiles.set(viewerSpaceId, [{ path: "docs/policy.txt", size: 512, mediaType: "text/plain", createdAt: "2026-12-10T10:00:00.000Z", author: { user: "Elena" } }]);

  // Return to the personal screen and reopen the nav list, or simulate a permissions update event on another space.
  gw.sendToUser("user:42", { type: "space.member_role_changed", spaceId: createdSpaceId, role: "owner" });
  const roNav = t.page.locator(`[data-testid="space-nav-item"][data-space-id="${viewerSpaceId}"]`);
  await expect(roNav).toBeVisible();
  await roNav.click();

  await expect(t.page.getByTestId("space-role")).toHaveText("Наблюдатель");
  await gw.waitForRaw("space.subscribe", (m) => m.spaceId === viewerSpaceId && m.threadId === "th_ro_1");
  await expect(t.page.getByTestId("viewer-readonly-notice")).toBeVisible();
  await expect(t.page.getByTestId("thread-create-form")).toHaveCount(0);
  await expect(t.page.getByTestId("thread-composer")).toHaveCount(0);

  gw.publishThread(viewerSpaceId, "th_ro_1", {
    type: "approval.request",
    requestId: "apr-ro-1",
    tool: "mcp_erp_po_create",
    args: {},
    runId: "run_ro_1",
    scope: "call",
    spaceId: viewerSpaceId,
    threadId: "th_ro_1",
  });
  await expect(t.page.getByTestId("thread-approval")).toBeVisible();
  await expect(t.page.getByTestId("thread-approval-open")).toHaveCount(0);

  await t.page.getByTestId("space-tab-members").click();
  const groups = t.page.getByTestId("member-department");
  await expect(groups).toHaveCount(3);
  await expect(groups.first()).toContainText("Минск / Продажи");
  await expect(groups.last()).toContainText("Без отдела");
  await expect(t.page.getByTestId("member-role-select")).toHaveCount(0);
  await groups.first().locator("summary").click();
  await expect(groups.first().getByTestId("member-row")).toBeHidden();
  await expect(groups.nth(1).getByTestId("member-row")).toBeVisible();

  await t.page.getByTestId("space-tab-files").click();
  await t.page.getByTestId("space-section-docs").click();
  await expect(t.page.getByTestId("space-file")).toHaveCount(1);
  await expect(t.page.getByTestId("space-upload")).toHaveCount(0);
  await expect(t.page.getByTestId("space-delete")).toHaveCount(0);
  await expect(t.page.getByTestId("space-open")).toBeVisible();
  await expect(t.page.getByTestId("space-save")).toBeVisible();
});

test("e2e-spaces-6: загрузка файлов и вставка из буфера прямо в чате треда", async () => {
  const ownNav = t.page.locator(`[data-testid="space-nav-item"][data-space-id="${createdSpaceId}"]`);
  await ownNav.click();
  await expect(t.page.getByTestId("space-title")).toHaveText("Q4 Launch: Romashka");
  await t.page.getByTestId("space-tab-threads").click();
  await expect(t.page.getByTestId("thread-composer")).toBeVisible();

  // 1. Attach a real .md file via the paperclip button in the thread composer.
  const tempDir = mkdtempSync(join(tmpdir(), "mb-e2e-thread-"));
  const mdPath = join(tempDir, "thread-brief.md");
  writeFileSync(mdPath, "# Краткий бриф\n\nПроверить цифры Q4.\n");
  await t.app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
  }, mdPath);

  await t.page.getByTestId("thread-attach").click();
  const briefUpload = await gw.waitForRaw("files.upload", (m) => m.spaceId === createdSpaceId && m.name === "thread-brief.md");
  expect(briefUpload.originThreadId).toBe(createdThreadId);
  await expect(t.page.getByTestId("attachment")).toHaveAttribute("data-state", "ready");
  await expect(t.page.getByTestId("attachment")).toContainText("thread-brief.md");

  await t.page.getByTestId("thread-input").fill("Коллеги, вот бриф треда");
  await t.page.getByTestId("thread-send").click();

  const sentWithMd = await gw.waitForRaw("user.message", (m) => m.spaceId === createdSpaceId && m.text === "Коллеги, вот бриф треда" && Array.isArray(m.attachments));
  expect(sentWithMd.threadId).toBe(createdThreadId);
  expect(sentWithMd.attachments).toEqual(["inbox/thread-brief.md"]);

  gw.publishThread(createdSpaceId, createdThreadId, {
    type: "thread.message",
    messageId: String(sentWithMd.clientMessageId),
    text: "Коллеги, вот бриф треда",
    attachments: ["inbox/thread-brief.md"],
    author: { kind: "user", id: "user:42", name: "Иван", role: "owner" },
  });

  const sentChip = t.page.locator('[data-testid="sent-attachment"]').last();
  await expect(sentChip).toContainText("thread-brief.md");
  await t.page.emulateMedia({ reducedMotion: "no-preference" });
  await t.page.evaluate(() => {
    document.addEventListener("transitionstart", (event) => {
      const pane = event.target as HTMLElement;
      if (event.propertyName === "transform" && pane.classList.contains("preview-surface")) {
        document.body.dataset.previewTransition = pane.parentElement?.dataset.phase;
      }
    });
  });
  await sentChip.click();
  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible();
  await expect(pane).toHaveClass(/w-\[60%\]/);
  await expect(t.page.locator("body")).toHaveAttribute("data-preview-transition", "opening");
  await expect(pane.locator("..")).toHaveAttribute("data-phase", "open");
  const width = await pane.evaluate((el) => el.getBoundingClientRect().width / el.closest('[data-testid="space-thread"]')!.getBoundingClientRect().width);
  expect(width).toBeCloseTo(0.6, 2);
  await expect(t.page.getByRole("dialog")).toHaveCount(0);
  await t.page.getByTestId("md-preview-close").click();
  await expect(pane).toHaveCount(0);
  await expect(t.page.locator("body")).toHaveAttribute("data-preview-transition", "closing");

  // 2. Paste a screenshot from clipboard (in-memory PNG without an on-disk path) via space.attachBuffers.
  await t.page.getByTestId("thread-input").evaluate((el) => {
    const dt = new DataTransfer();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    dt.items.add(new File([pngBytes], "screenshot.png", { type: "image/png" }));
    const ev = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(ev, "clipboardData", { value: dt });
    el.dispatchEvent(ev);
  });

  const imageUpload = await gw.waitForRaw("files.upload", (m) => m.spaceId === createdSpaceId && m.name === "screenshot.png");
  expect(imageUpload.originThreadId).toBe(createdThreadId);
  await expect(t.page.getByTestId("attachment")).toHaveAttribute("data-state", "ready");
  await expect(t.page.getByTestId("attachment")).toContainText("screenshot.png");

  await t.page.getByTestId("thread-send").click();
  const sentWithPng = await gw.waitForRaw(
    "user.message",
    (m) => m.spaceId === createdSpaceId && Array.isArray(m.attachments) && (m.attachments as string[]).includes("inbox/screenshot.png"),
  );
  expect(sentWithPng.threadId).toBe(createdThreadId);
});

test("e2e-spaces-7: упоминание участника и переходы по ссылкам в треде", async () => {
  await t.page.getByTestId("thread-create-title").fill("План запуска");
  await t.page.getByTestId("thread-create-submit").click();
  const second = await gw.waitForRaw("space.subscribe", (m) => m.spaceId === createdSpaceId && m.threadId !== createdThreadId && m.threadId !== "th_long_check");
  const input = t.page.getByTestId("thread-input");
  await input.fill("@Дми");
  await input.press("Enter");
  await expect(input).toHaveValue("@Дмитрий Иванов ");
  await input.pressSequentially("#Rom");
  await t.page.getByTestId("mention-option").filter({ hasText: "Запуск Romashka" }).click();
  await input.pressSequentially("#Read");
  await t.page.getByTestId("mention-option").filter({ hasText: "Read Only Space" }).click();
  await t.page.getByTestId("thread-send").click();
  const text = "@user:7 #thread:" + createdThreadId + " #space:spc_viewer_ro";
  const sent = await gw.waitForRaw("user.message", (m) => m.text === text);
  expect(sent.mentions).toEqual(["user:7"]);
  const publish = () =>
    gw.publishThread(createdSpaceId, String(second.threadId), {
      type: "thread.message",
      messageId: String(sent.clientMessageId),
      text,
      author: { kind: "user", id: "user:42", name: "Иван", role: "owner" },
    });
  publish();
  const refs = t.page.getByTestId("thread-reference");
  await expect(refs).toHaveCount(3);
  await refs.first().click();
  await expect(t.page.locator('[data-testid="member-row"][data-focused="true"]')).toContainText("Дмитрий Иванов");
  await t.page.getByTestId("space-tab-threads").click();
  await refs.nth(1).click();
  await expect(t.page.getByTestId("thread-title")).toHaveText("Запуск Romashka");
  await t.page.getByTestId("thread-item").filter({ hasText: "План запуска" }).click();
  await refs.last().click();
  await expect(t.page.getByTestId("space-title")).toHaveText("Read Only Space");
});

test("настройки пользователя меняют язык и тему без закрытия треда", async () => {
  await expect(t.page.getByTestId("theme-toggle")).toHaveCount(0);
  await t.page.getByTestId("user-settings").click();
  await t.page.getByTestId("avatar-input").setInputFiles("renderer/public/media/emoji-wave.webp");
  const photo = t.page.locator("#preferences [data-testid=user-avatar] img");
  await expect(photo).toHaveAttribute("src", /^data:image\/webp;base64,/);
  expect(cortex.users.get("user:42")?.avatarUrl).toBe(await photo.getAttribute("src"));
  await t.page.getByTestId("avatar-reset").click();
  await expect(photo).toHaveCount(0);
  expect(cortex.users.get("user:42")?.avatarUrl).toBeNull();
  await t.page.getByTestId("theme-light").click();
  const html = t.page.locator("html");
  await expect(html).not.toHaveClass(/dark/);
  const select = t.page.getByTestId("user-language");
  await select.selectOption("en");
  await expect(html).toHaveAttribute("lang", "en");
  expect(cortex.users.get("user:42")?.language).toBe("en");
  await expect(t.page.getByTestId("theme-dark")).toHaveText("Dark theme");
  await select.selectOption("ar");
  await expect(html).toHaveAttribute("dir", "rtl");
  await select.selectOption("ru");
  await expect(html).toHaveAttribute("lang", "ru");
  await t.page.getByTestId("theme-dark").click();
  await expect(html).toHaveClass(/dark/);
  await t.page.keyboard.press("Escape");
  await expect(select).toBeHidden();
  await expect(t.page.getByTestId("space-title")).toHaveText("Read Only Space");
});

test("Файлы и ресурсы — сортировка, фильтры и выбор периода рядом с просмотром", async () => {
  const page = t.page;
  const byId = (id: string) => page.getByTestId(id);
  const thread = spaceThreads.get(createdSpaceId)!.find((item) => item.title === "План запуска")!;
  const files = [
    ["Контракт.pdf", "2026-02-01T09:00:00Z", createdThreadId],
    ["Стратегия продаж.md", "2026-12-03T12:00:00Z", thread.id],
    ["Подготовка к встрече.docx", "2026-12-02T10:00:00Z", createdThreadId],
    ["Данные продаж за четвёртый квартал.xlsx", "2026-12-03T10:00:00Z", createdThreadId],
    ["Инструкция.md", "2026-11-16T09:00:00Z", undefined],
  ] as const;
  spaceFiles.set(
    createdSpaceId,
    files.map(([name, createdAt, originThreadId], i) => ({
      path: "inbox/" + name,
      createdAt,
      originThreadId,
      size: (i + 1) * 84232,
      mediaType: "application/octet-stream",
      author: { user: "user:7", ...(i === 3 ? { agent: "sales-report" } : {}) },
    })),
  );
  await page.locator(`[data-testid="space-nav-item"][data-space-id="${createdSpaceId}"]`).click();
  await byId("space-tab-files").click();
  const cards = byId("space-file");
  await expect(cards).toHaveCount(5);
  await expect(cards.first()).toContainText("Стратегия продаж.md");
  await expect(cards.last()).toContainText("Контракт.pdf");
  await expect(byId("file-day")).toHaveCount(4);
  await byId("file-thread").click();
  const threadMenu = byId("file-thread-menu");
  await expect(threadMenu).toBeVisible();
  await threadMenu.getByRole("searchbox").fill("rom");
  await threadMenu.getByRole("button", { name: /Запуск Romashka/ }).click();
  await expect(cards).toHaveCount(3);
  await byId("file-search").fill("ПРОДАЖ");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("квартал.xlsx");
  await byId("file-reset").click();
  await expect(cards).toHaveCount(5);
  await byId("file-period").click();
  await byId("file-period-menu").getByRole("button", { name: "Сегодня" }).click();
  await expect(byId("file-reset")).toBeVisible();
  await byId("file-reset").click();
  await byId("user-settings").click();
  await byId("theme-light").click();
  await page.keyboard.press("Escape");
  await cards.first().getByTestId("space-open").click();
  await expect(page.locator(".preview-surface")).toHaveAttribute("data-phase", "open");
  await byId("file-period").click();
  const menu = byId("file-period-menu");
  await expect(menu).toBeVisible();
  await menu.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((a) => a.finished));
  });
  const bounds = (await menu.boundingBox())!;
  const pane = (await byId("file-preview-pane").boundingBox())!;
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(pane.x + 1);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual((await page.evaluate(() => innerHeight)) + 1);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(byId("file-preview-pane")).toBeVisible();
  await byId("md-preview-close").click();
  await expect(byId("file-preview-pane")).toBeHidden();
});
