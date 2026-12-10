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

  // Привязываем агента и MCP к созданному пространству и обновляем карточку пространства.
  const sp = cortex.spaces.get(createdSpaceId);
  if (!sp) throw new Error("created space missing in mock-cortex");
  sp.agents.push({ agentId: "sales-report", title: "Sales Report", status: "active", currentVersion: 2 });
  sp.connections.push({ connectionId: "mcp_erp", title: "ERP", kind: "mcp", status: "open", requiresApproval: true });

  await t.page.getByTestId("thread-create-title").fill("Запуск Romashka");
  await t.page.getByTestId("thread-create-submit").click();
  await expect(t.page.getByTestId("thread-title")).toHaveText("Запуск Romashka");

  const sub = await gw.waitForRaw("space.subscribe", (m) => m.spaceId === createdSpaceId);
  createdThreadId = String(sub.threadId);
  expect(createdThreadId).toBeTruthy();

  // Перезаходим в пространство, чтобы загрузился обновлённый ростер агентов/MCP.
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

  await t.page.getByTestId("space-delete").nth(1).click();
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

  // Ручная проверка №1: проверяем перенос и отсутствие клиппинга кнопок при длинных (>80 символов) названиях.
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
  const btnBox = await w2.getByTestId("approval-approve").boundingBox();
  const spaceBox = await w2.getByTestId("approval-space").boundingBox();
  expect(btnBox).not.toBeNull();
  expect(spaceBox).not.toBeNull();
  expect((btnBox?.x ?? 0) + (btnBox?.width ?? 0)).toBeLessThanOrEqual(560);
  expect((btnBox?.y ?? 0) + (btnBox?.height ?? 0)).toBeLessThanOrEqual(600);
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
    members: [{ userId: "user:42", email: "user42@example.com", role: "viewer" }],
    agents: [{ agentId: "sales-report", title: "Sales Report", status: "active", currentVersion: 1 }],
    connections: [],
  });
  spaceThreads.set(viewerSpaceId, [
    { id: "th_ro_1", spaceId: viewerSpaceId, title: "Чтение", updatedAt: "2026-12-10T10:00:00.000Z", messageCount: 0 },
  ]);
  spaceFiles.set(viewerSpaceId, [
    { path: "docs/policy.txt", size: 512, mediaType: "text/plain", createdAt: "2026-12-10T10:00:00.000Z", author: { user: "Elena" } },
  ]);

  // Возвращаемся на личный экран и переоткрываем nav-список или симулируем событие обновления прав на другом пространстве.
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

  // 1. Прикрепление реального .md файла через скрепку в композиторе треда.
  const tempDir = mkdtempSync(join(tmpdir(), "mb-e2e-thread-"));
  const mdPath = join(tempDir, "thread-brief.md");
  writeFileSync(mdPath, "# Краткий бриф\n\nПроверить цифры Q4.\n");
  await t.app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as typeof dialog.showOpenDialog;
  }, mdPath);

  await t.page.getByTestId("thread-attach").click();
  await gw.waitForRaw("files.upload", (m) => m.spaceId === createdSpaceId && m.name === "thread-brief.md");
  await expect(t.page.getByTestId("attachment")).toHaveAttribute("data-state", "ready");
  await expect(t.page.getByTestId("attachment")).toContainText("thread-brief.md");

  await t.page.getByTestId("thread-input").fill("Коллеги, вот бриф треда");
  await t.page.getByTestId("thread-send").click();

  const sentWithMd = await gw.waitForRaw(
    "user.message",
    (m) => m.spaceId === createdSpaceId && m.text === "Коллеги, вот бриф треда" && Array.isArray(m.attachments),
  );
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
  await sentChip.click();
  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible();
  await expect(pane).toHaveClass(/w-\[60%\]/);
  await expect(t.page.getByRole("dialog")).toHaveCount(0);
  await t.page.getByTestId("md-preview-close").click();
  await expect(pane).toHaveCount(0);

  // 2. Вставка скриншота из буфера обмена (in-memory PNG без пути на диске) через space.attachBuffers.
  await t.page.getByTestId("thread-input").evaluate((el) => {
    const dt = new DataTransfer();
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    dt.items.add(new File([pngBytes], "screenshot.png", { type: "image/png" }));
    const ev = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(ev, "clipboardData", { value: dt });
    el.dispatchEvent(ev);
  });

  await gw.waitForRaw("files.upload", (m) => m.spaceId === createdSpaceId && m.name === "screenshot.png");
  await expect(t.page.getByTestId("attachment")).toHaveAttribute("data-state", "ready");
  await expect(t.page.getByTestId("attachment")).toContainText("screenshot.png");

  await t.page.getByTestId("thread-send").click();
  const sentWithPng = await gw.waitForRaw(
    "user.message",
    (m) =>
      m.spaceId === createdSpaceId &&
      Array.isArray(m.attachments) &&
      (m.attachments as string[]).includes("inbox/screenshot.png"),
  );
  expect(sentWithPng.threadId).toBe(createdThreadId);
});
