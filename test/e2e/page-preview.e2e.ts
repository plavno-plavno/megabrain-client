import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const FIXTURES_DIR = new URL("../fixtures/pages/", import.meta.url);
const readFixture = (name: string): Buffer => readFileSync(new URL(name, FIXTURES_DIR));
const sha256Of = (buf: Buffer): string => createHash("sha256").update(buf).digest("hex");

const USER = "user:42";

let gw: MockGateway;
let cortex: MockCortex;
let fileServer: Server;
let fileServerUrl: string;
let t: LaunchedApp;
let caFile: string;

const deckBytes = readFixture("deck.html");
const hostileBytes = readFixture("hostile.html");
const hangBytes = readFixture("hang.html");
const reportBytes = readFixture("deck.report.json");
const thumbBytes = readFixture("thumb.png");
const evilSvgBytes = readFixture("evil.svg");

const fixturesByPath = new Map<string, { body: Buffer; contentType: string }>([
  ["artifacts/page-builder/r1/deck.html", { body: deckBytes, contentType: "text/html; charset=utf-8" }],
  ["artifacts/page-builder/r1/deck.report.json", { body: reportBytes, contentType: "application/json; charset=utf-8" }],
  ["artifacts/page-builder/r1/thumb.png", { body: thumbBytes, contentType: "image/png" }],
  ["artifacts/page-builder/r1/evil.svg", { body: evilSvgBytes, contentType: "image/svg+xml" }],
  ["artifacts/page-builder/r2/mismatch.html", { body: deckBytes, contentType: "text/html; charset=utf-8" }],
  ["artifacts/page-builder/r3/hostile.html", { body: hostileBytes, contentType: "text/html; charset=utf-8" }],
  ["artifacts/page-builder/r4/hang.html", { body: hangBytes, contentType: "text/html; charset=utf-8" }],
  ["docs/draft.html", { body: Buffer.from("<!doctype html><html><body><h1>Draft</h1></body></html>"), contentType: "text/html; charset=utf-8" }],
]);

interface DebugPreview {
  previewId: string;
  origin: string;
  state: string;
  visible: boolean;
  blockedRequests: number;
  blockedNavigations: number;
  suppressedDialogs: number;
}

async function getPreviewDebug(): Promise<DebugPreview | null> {
  return t.app.evaluate(() => {
    const mb = (
      globalThis as {
        __mb?: {
          pagePreview?: {
            getActiveDebugInfo():
              | {
                  previewId: string;
                  origin: string;
                  state: string;
                  visible: boolean;
                  blockedRequests: number;
                  blockedNavigations: number;
                  suppressedDialogs: number;
                }
              | undefined;
          };
        };
      }
    ).__mb;
    const info = mb?.pagePreview?.getActiveDebugInfo();
    if (!info) return null;
    return {
      previewId: info.previewId,
      origin: info.origin,
      state: info.state,
      visible: info.visible,
      blockedRequests: info.blockedRequests,
      blockedNavigations: info.blockedNavigations,
      suppressedDialogs: info.suppressedDialogs,
    };
  });
}

async function evalInPreview<T>(code: string): Promise<T> {
  return t.app.evaluate(async (_electron, expr) => {
    const mb = (
      globalThis as {
        __mb?: {
          pagePreview?: {
            getActiveDebugInfo(): { webContents: { executeJavaScript(s: string): Promise<unknown> } } | undefined;
          };
        };
      }
    ).__mb;
    const wc = mb?.pagePreview?.getActiveDebugInfo()?.webContents;
    if (!wc) throw new Error("no active preview webContents");
    return wc.executeJavaScript(expr);
  }, code) as Promise<T>;
}

async function sendPreviewKey(keyCode: string): Promise<void> {
  await t.app.evaluate(async (_electron, key) => {
    const mb = (
      globalThis as {
        __mb?: {
          pagePreview?: {
            getActiveDebugInfo(): {
              webContents: {
                focus(): void;
                sendInputEvent(e: { type: "keyDown" | "char" | "keyUp"; keyCode: string }): void;
              };
            } | undefined;
          };
        };
      }
    ).__mb;
    const wc = mb?.pagePreview?.getActiveDebugInfo()?.webContents;
    if (!wc) throw new Error("no active preview webContents");
    wc.focus();
    wc.sendInputEvent({ type: "keyDown", keyCode: key });
    if (key.length === 1) wc.sendInputEvent({ type: "char", keyCode: key });
    wc.sendInputEvent({ type: "keyUp", keyCode: key });
  }, keyCode);
}

test.beforeAll(async () => {
  fileServer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const targetPath = url.searchParams.get("path") ?? "";
    const entry = fixturesByPath.get(targetPath);
    if (!entry) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-type": entry.contentType }).end(entry.body);
  });
  await new Promise<void>((r) => fileServer.listen(0, "127.0.0.1", r));
  fileServerUrl = `http://127.0.0.1:${(fileServer.address() as AddressInfo).port}`;

  gw = await startMockGateway();
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  gw.onRawMessage = (_sender, m, reply) => {
    if (m.type === "files.download" && typeof m.path === "string") {
      reply({
        type: "files.download.ready",
        requestId: m.requestId,
        url: `${fileServerUrl}/download?path=${encodeURIComponent(m.path)}`,
        expiresAt: "2099-01-01T00:00:00.000Z",
      });
    }
  };

  const dir = mkdtempSync(join(tmpdir(), "mb-page-ca-"));
  caFile = join(dir, "ca.pem");
  writeFileSync(caFile, gw.ca);

  t = await launchApp({
    MB_CORTEX_URL: cortex.url,
    MB_GATEWAY_URL: gw.url,
    MB_GATEWAY_CA_FILE: caFile,
    MB_E2E_BROWSER: "follow",
    MB_PAGE_HANG_TIMEOUT_MS: "1200",
  });

  // Intercept shell.openPath so "Open in browser" never spawns a real OS browser during CI.
  await t.app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __openedPaths?: string[] }).__openedPaths = opened;
    shell.openPath = async (p: string) => {
      opened.push(p);
      return "";
    };
  });

  // Sign in.
  await expect(t.page.getByTestId("login")).toBeVisible();
  await t.page.getByTestId("login-button").click();
  await expect(t.page.getByTestId("connection")).toHaveAttribute("data-state", "online", { timeout: 15_000 });
  await gw.waitFor("stream.resume");
});

test.afterAll(async () => {
  await t?.app.close();
  await gw?.close();
  await cortex?.close();
  await new Promise<void>((r) => fileServer?.close(() => r()));
});

test("Electron 45.7.0 закреплён, CSP app://ui строгая и поток page.progress -> ArtifactCard -> 60% сплит-предпросмотр работает", async () => {
  const electronVer = await t.app.evaluate(() => process.versions.electron);
  expect(electronVer).toBe("45.7.0");

  // The compiled page must be visible before the first layout or behavior check.
  gw.publishExtended(USER, {
    type: "page.progress", runId: "run_deck_1", parentRunId: "parent_1", phase: "generate", iteration: 2, maxIterations: 3,
    plan: { title: "Презентация Q4", sections: ["Продажи", "Динамика"] },
    thumbnail: "data:image/png;base64," + thumbBytes.toString("base64"),
  });
  const live = t.page.getByTestId("page-build-pane");
  await expect(live).toBeVisible();
  await expect(t.page.getByTestId("dialog-main")).toBeVisible();
  await expect.poll(() => live.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
  await expect(t.page.getByTestId("page-progress-card").first()).toContainText("Презентация Q4");
  await expect(t.page.getByTestId("page-progress-checks")).toHaveCount(0);

  // 1. Live 6-step page.progress with PNG thumbnail.
  gw.publishExtended(USER, {
    type: "page.progress",
    runId: "run_deck_1",
    parentRunId: "parent_1",
    phase: "check",
    iteration: 2,
    maxIterations: 3,
    checks: { errors: 0, warnings: 1 },
    review: { overall: 4.5, pass: true },
    message: "Проверяем презентацию Q4",
    thumbnail: { path: "artifacts/page-builder/r1/thumb.png" },
  });

  const progressCard = t.page.getByTestId("page-progress-card").first();
  await expect(progressCard).toBeVisible();
  await expect(progressCard).toHaveAttribute("data-collapsed", "false");
  await expect(progressCard.getByTestId("page-progress-thumbnail")).toBeVisible();
  const thumbSrc = await progressCard.getByTestId("page-progress-thumbnail").getAttribute("src");
  expect(thumbSrc).toMatch(/^data:image\/png;base64,/);

  // 2. Complete with done + tool.finished (artifact.page).
  gw.publishExtended(USER, {
    type: "page.progress",
    runId: "run_deck_1",
    parentRunId: "parent_1",
    phase: "done",
    iteration: 2,
    maxIterations: 3,
    review: { overall: 4.5, pass: true },
  });
  gw.publishExtended(USER, {
    type: "tool.finished",
    toolCallId: "tc_deck_1",
    tool: "page.create@1",
    outcome: "ok",
    runId: "parent_1",
    artifact: {
      path: "artifacts/page-builder/r1/deck.html",
      title: "Презентация Q4",
      mediaType: "text/html",
      page: {
        sha256: sha256Of(deckBytes),
        status: "passed_with_warnings",
        electron: "45.7.0",
        reportPath: "artifacts/page-builder/r1/deck.report.json",
        kind: "presentation",
      },
    },
  });

  await expect(progressCard).toHaveAttribute("data-collapsed", "true");
  const card = t.page.getByTestId("artifact").first();
  await expect(card.getByTestId("artifact-page-kind")).toHaveText("Презентация");
  await expect(card.getByTestId("artifact-page-status")).toHaveAttribute("data-status", "passed_with_warnings");

  // 3. Click ArtifactCard -> right 60% split view without dialogs/modals/iframes; CSP unchanged.
  await card.click();
  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible();
  await expect(t.page.getByTestId("dialog-main")).toBeVisible();
  expect(await t.page.locator('[role="dialog"]').count()).toBe(0);
  expect(await t.page.locator("iframe").count()).toBe(0);

  const csp = await t.page.evaluate(async () => (await fetch(location.href)).headers.get("content-security-policy"));
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("frame-src 'none'");
  expect(csp).toContain("img-src 'self' data:");

  await expect.poll(async () => (await getPreviewDebug())?.state, { timeout: 10_000 }).toBe("ready");
  await expect.poll(async () => (await getPreviewDebug())?.visible, { timeout: 10_000 }).toBe(true);
  const dbg = await getPreviewDebug();
  expect(dbg?.origin).toMatch(/^agent-page:\/\/p-[a-f0-9]{16}$/);

  // 4. Slide deck keyboard keys (ArrowRight, Space, f, n) delivered into WebContentsView.
  await sendPreviewKey("Right");
  await sendPreviewKey("Space");
  await sendPreviewKey("n");
  await sendPreviewKey("f");
  const deckState = await evalInPreview<{ slide: number; notesOpen: boolean; focusMode: boolean }>("window.__deckState");
  expect(deckState.slide).toBe(3);
  expect(deckState.notesOpen).toBe(true);
  expect(deckState.focusMode).toBe(true);

  // 5. Synthetic untrusted Escape does NOT close the preview.
  await evalInPreview("window.__dispatchSyntheticEscape()");
  await t.page.waitForTimeout(200);
  await expect(pane).toBeVisible();

  // 6. Page-consumed Escape closes only the in-page submodal; preview stays open.
  await evalInPreview("window.__openSubmodal()");
  await sendPreviewKey("Escape");
  await t.page.waitForTimeout(200);
  await expect(pane).toBeVisible();
  expect(await evalInPreview<boolean>("window.__deckState.modalOpen")).toBe(false);

  // 7. Switching to Code and Verification Report hides native WebContentsView; Report is inline without modal/XSS.
  await t.page.getByTestId("html-mode-source").click();
  await expect(t.page.getByTestId("code-editor")).toBeVisible();
  await expect.poll(async () => (await getPreviewDebug())?.visible).toBe(false);

  await t.page.getByTestId("html-mode-report").click();
  const reportView = t.page.getByTestId("page-report-view");
  await expect(reportView).toBeVisible();
  expect(await t.page.locator('[role="dialog"]').count()).toBe(0);
  await expect(reportView).toContainText("4.5 / 5");
  expect(await reportView.locator("script, img").count()).toBe(0);

  await t.page.getByTestId("html-mode-preview").click();
  await expect.poll(async () => (await getPreviewDebug())?.visible).toBe(true);

  // 8. Opening create-space-modal immediately hides native WebContentsView; closing restores it.
  await t.page.getByTestId("space-create-btn").click();
  await expect(t.page.getByTestId("create-space-modal")).toBeVisible();
  await expect.poll(async () => (await getPreviewDebug())?.visible).toBe(false);
  await t.page.getByTestId("create-space-cancel").click();
  await expect(t.page.getByTestId("create-space-modal")).toBeHidden();
  await expect.poll(async () => (await getPreviewDebug())?.visible).toBe(true);

  // 9. Confirmed "Open in browser" writes temp HTML copy only after confirmation.
  await t.page.getByTestId("html-preview-open-browser").click();
  await expect(t.page.getByTestId("html-browser-confirm")).toBeVisible();
  expect(await t.app.evaluate(() => (globalThis as { __openedPaths?: string[] }).__openedPaths?.length ?? 0)).toBe(0);
  await t.page.getByTestId("html-browser-confirm-yes").click();
  await expect(t.page.getByTestId("html-browser-confirm")).toBeHidden();
  const openedPaths = await t.app.evaluate(() => (globalThis as { __openedPaths?: string[] }).__openedPaths ?? []);
  expect(openedPaths.some((p) => p.includes("megabrain-pages") && p.endsWith("deck.html"))).toBe(true);

  // 10. Trusted unconsumed Escape inside WebContentsView closes the split preview pane.
  await sendPreviewKey("Escape");
  await expect(pane).toBeHidden({ timeout: 5_000 });
  await expect.poll(async () => await getPreviewDebug()).toBeNull();
});

test("Враждебный HTML: zero-network, подавление диалогов/popups, изоляция localStorage и восстановление после зависания", async () => {
  // 1. Electron version mismatch banner on 45.6.1 artifact.
  gw.publishExtended(USER, {
    type: "tool.finished",
    toolCallId: "tc_mismatch",
    tool: "page.create@1",
    outcome: "ok",
    artifact: {
      path: "artifacts/page-builder/r2/mismatch.html",
      title: "Старый артефакт",
      mediaType: "text/html",
      page: {
        sha256: sha256Of(deckBytes),
        status: "passed",
        electron: "45.6.1",
        kind: "report",
      },
    },
  });

  // 2. Hostile HTML artifact.
  gw.publishExtended(USER, {
    type: "tool.finished",
    toolCallId: "tc_hostile",
    tool: "page.create@1",
    outcome: "ok",
    artifact: {
      path: "artifacts/page-builder/r3/hostile.html",
      title: "Враждебная страница",
      mediaType: "text/html",
      page: {
        sha256: sha256Of(hostileBytes),
        status: "best_effort",
        electron: "45.7.0",
      },
    },
  });

  // 3. Hanging HTML artifact.
  gw.publishExtended(USER, {
    type: "tool.finished",
    toolCallId: "tc_hang",
    tool: "page.create@1",
    outcome: "ok",
    artifact: {
      path: "artifacts/page-builder/r4/hang.html",
      title: "Зависающая страница",
      mediaType: "text/html",
      page: {
        sha256: sha256Of(hangBytes),
        status: "best_effort",
        electron: "45.7.0",
      },
    },
  });

  const artifacts = t.page.getByTestId("artifact");
  // Open hostile HTML first.
  await artifacts.filter({ hasText: "Враждебная страница" }).click();
  await expect.poll(async () => (await getPreviewDebug())?.state, { timeout: 10_000 }).toBe("ready");

  // Wait for hostile fetch/ws probes to settle and inspect isolation guarantees.
  await expect
    .poll(async () => await evalInPreview<{ fetchBlocked: boolean; wsBlocked: boolean }>("window.__hostileReport"), {
      timeout: 5_000,
    })
    .toMatchObject({ fetchBlocked: true, wsBlocked: true });

  const hostileReport = await evalInPreview<{
    hasRequire: boolean;
    hasProcess: boolean;
    hasMegabrain: boolean;
    popupBlocked: boolean;
    dialogsSuppressed: boolean;
    storageWritten: boolean;
  }>("window.__hostileReport");
  expect(hostileReport.hasRequire).toBe(false);
  expect(hostileReport.hasProcess).toBe(false);
  expect(hostileReport.hasMegabrain).toBe(false);
  expect(hostileReport.popupBlocked).toBe(true);
  expect(hostileReport.dialogsSuppressed).toBe(true);
  expect(hostileReport.storageWritten).toBe(true);
  expect(await t.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect((await getPreviewDebug())?.blockedNavigations).toBeGreaterThanOrEqual(1);

  // Switch to mismatch artifact -> verifies fresh isolated storage (cannot read hostile_secret!) + Electron mismatch banner.
  await artifacts.filter({ hasText: "Старый артефакт" }).click();
  await expect.poll(async () => (await getPreviewDebug())?.state, { timeout: 10_000 }).toBe("ready");
  await expect(t.page.getByTestId("html-electron-mismatch-banner")).toContainText("45.6.1");
  await expect(t.page.getByTestId("html-electron-mismatch-banner")).toContainText("45.7.0");
  const leaked = await evalInPreview<{ ls: string | null; cookie: string }>(
    '({ ls: localStorage.getItem("hostile_secret"), cookie: document.cookie })',
  );
  expect(leaked.ls).toBeNull();
  expect(leaked.cookie).toBe("");

  // Open hanging HTML -> watchdog terminates only preview renderer; main window stays responsive and shows recovery UI.
  await artifacts.filter({ hasText: "Зависающая страница" }).click();
  const recovery = t.page.getByTestId("html-preview-recovery");
  await expect(recovery).toBeVisible({ timeout: 10_000 });
  await expect(recovery).toHaveAttribute("data-state", "hung");

  // Main window remains fully interactive: switch to Code from recovery screen.
  await t.page.getByTestId("html-recovery-source").click();
  await expect(t.page.getByTestId("code-editor")).toBeVisible();

  await t.page.getByTestId("md-preview-close").click();
  await expect(t.page.getByTestId("file-preview-pane")).toBeHidden();
});

test("открытый HTML обновляется после публикации правки и плавно переключается между файлами", async () => {
  const oldPath = "artifacts/page-builder/r1/deck.html";
  const path = "artifacts/page-builder/revised/updated.html";
  const body = Buffer.from("<!doctype html><html><body><h1>Обновлено</h1></body></html>");
  fixturesByPath.set(path, { body, contentType: "text/html; charset=utf-8" });
  const cards = t.page.getByTestId("artifact");
  await cards.first().click();
  await expect.poll(async () => (await getPreviewDebug())?.visible).toBe(true);
  const original = await getPreviewDebug();
  gw.publishExtended(USER, {
    type: "tool.finished", toolCallId: "tc-revision", tool: "page.create@1", outcome: "ok",
    artifact: {
      path, title: "Обновлено", mediaType: "text/html",
      page: { revisionOf: oldPath, sha256: sha256Of(body), status: "passed", electron: "45.7.0" },
    },
  });
  await expect(t.page.getByTestId("md-preview-title")).toHaveText("updated.html");
  await expect.poll(async () => (await getPreviewDebug())?.visible).toBe(true);
  expect((await getPreviewDebug())?.previewId).not.toBe(original?.previewId);
  expect(await evalInPreview("document.querySelector('h1').textContent")).toBe("Обновлено");

  const tray = t.page.locator(".preview-surface");
  await expect(tray).toHaveAttribute("data-phase", "open");
  const chat = t.page.getByTestId("dialog-main");
  const chatWidth = (await chat.boundingBox())!.width;
  await cards.first().click();
  await expect(tray).toHaveAttribute("data-phase", "leaving");
  await expect(t.page.getByTestId("md-preview-title")).toHaveText("updated.html");
  await expect(tray).toHaveAttribute("data-phase", "entering");
  await expect(t.page.getByTestId("md-preview-title")).toHaveText("deck.html");
  expect((await chat.boundingBox())!.width).toBe(chatWidth);
  await expect(tray).toHaveAttribute("data-phase", "open");
  await expect.poll(async () => (await getPreviewDebug())?.visible).toBe(true);
  await cards.last().click();
  await cards.first().click();
  await cards.last().click();
  await expect(t.page.getByTestId("md-preview-title")).toHaveText("updated.html");
  await expect(tray).toHaveAttribute("data-phase", "open");
  await expect.poll(async () => (await getPreviewDebug())?.visible).toBe(true);
  expect(await evalInPreview("document.querySelector('h1').textContent")).toBe("Обновлено");
  await t.page.getByTestId("md-preview-close").click();
  await expect(tray).toHaveCount(0);
});
