import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import JSZip from "jszip";
import { compileDocx, createBlueprintFromTemplate, parseDocx } from "../../src/shared/docx-kit/index.js";
import type { SearchHit } from "../../src/shared/search.js";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const USER = "user:42";
const SPACE_EDITOR = "spc_docx_ed";
const SPACE_VIEWER = "spc_docx_vw";
const THREAD_ID = "thr_docx_1";
const SEARCH_SENTINEL = "КВАРЦ_СЛОВО_42";

let gw: MockGateway;
let cortex: MockCortex;
let t: LaunchedApp;
let caFile: string;
const cspViolations: string[] = [];

async function buildExternalDocx(sentinel: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Внешний документ MS Word</w:t></w:r></w:p>
        <w:p>
          <w:commentRangeStart w:id="0"/>
          <w:ins w:id="1" w:author="Word"><w:r><w:t>Условие ${sentinel} из внешнего файла.</w:t></w:r></w:ins>
        </w:p>
      </w:body>
    </w:document>`,
  );
  zip.file("word/comments.xml", `<?xml version="1.0"?><w:comments/>`);
  zip.file("word/vbaProject.bin", new Uint8Array([1, 2, 3, 4]));
  return zip.generateAsync({ type: "uint8array" });
}

test.beforeAll(async () => {
  gw = await startMockGateway();
  await gw.configureFiles({ enabled: true, readonlySpaceIds: [SPACE_VIEWER] });
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  cortex.spaces.set(SPACE_EDITOR, {
    id: SPACE_EDITOR,
    slug: "docx-ed",
    title: "Команда Редакторы",
    description: "Редактирование документов",
    status: "active",
    members: [{ userId: USER, name: "Анна", email: "anna@acme.test", role: "editor" }],
    agents: [{ agentId: "sales-report", title: "Аналитик", status: "active" }],
    connections: [],
  });
  cortex.spaces.set(SPACE_VIEWER, {
    id: SPACE_VIEWER,
    slug: "docx-vw",
    title: "Команда Наблюдатели",
    description: "Только просмотр",
    status: "active",
    members: [{ userId: USER, name: "Анна", email: "anna@acme.test", role: "viewer" }],
    agents: [],
    connections: [],
  });

  // Seed files in personal & shared spaces
  const artifactBp = createBlueprintFromTemplate("report", "Сводка Q4");
  const artifactCompiled = await compileDocx(artifactBp);
  gw.putFile("artifacts/harness/r1/summary.docx", artifactCompiled.bytes);

  const sharedBp = createBlueprintFromTemplate("memo", "Общий регламент");
  const sharedCompiled = await compileDocx(sharedBp);
  gw.putFile("docs/shared-doc.docx", sharedCompiled.bytes);
  gw.putFile("docs/viewer-doc.docx", sharedCompiled.bytes, { spaceId: SPACE_VIEWER });
  gw.putFile("artifacts/harness/r2/team-brief.docx", artifactCompiled.bytes, { spaceId: SPACE_EDITOR });

  const externalBytes = await buildExternalDocx(SEARCH_SENTINEL);
  gw.putFile("inbox/external.docx", externalBytes);

  const searchHits: SearchHit[] = [
    {
      id: "hit-ext-docx",
      kind: "file",
      scope: "personal",
      filePath: "inbox/external.docx",
      section: "inbox/",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      title: "Внешний документ MS Word",
      snippet: `Условие ${SEARCH_SENTINEL} из внешнего файла`,
      titleHighlights: [],
      snippetHighlights: [{ start: 8, end: 8 + SEARCH_SENTINEL.length }],
      updatedAt: "2026-12-12T10:00:00Z",
      score: 1.0,
    },
  ];
  gw.configureSearch({ hits: searchHits });

  gw.publishThread(SPACE_EDITOR, THREAD_ID, {
    type: "tool.finished",
    toolCallId: "tc-space-doc",
    tool: "doc.create",
    outcome: "ok",
    artifact: {
      path: "artifacts/harness/r2/team-brief.docx",
      title: "Командный бриф",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      doc: { pageCount: 2, wordCount: 410, sectionsCount: 2, fidelity: "lossless", visualStatus: "passed" },
    },
  });

  gw.onRawMessage = (_sender, m, reply) => {
    if (m.type === "threads.list") {
      reply({
        type: "threads.listing",
        requestId: m.requestId,
        spaceId: m.spaceId,
        threads: [{ id: THREAD_ID, spaceId: m.spaceId, title: "Документы", updatedAt: "2026-12-12T10:00:00Z", messageCount: 1 }],
      });
      return;
    }
    if (m.type === "spaces.unread.sync") {
      reply({ type: "spaces.unread.snapshot", requestId: m.requestId, spaces: [] });
      return;
    }
  };

  caFile = join(mkdtempSync(join(tmpdir(), "mb-docx-ca-")), "ca.pem");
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

  // Sign in via SSO mock
  await t.page.getByTestId("login-button").click();
  await expect(t.page.getByTestId("connection")).toHaveAttribute("data-state", "online", { timeout: 15_000 });
});

test.afterAll(async () => {
  await t?.app.close().catch(() => undefined);
  await gw?.close().catch(() => undefined);
  await cortex?.close().catch(() => undefined);
});

test("e2e: Word-артефакт в личном диалоге — 60% сплит-панель, Доработать с агентом и Сохранить в docs/", async () => {
  gw.publishExtended(USER, {
    type: "tool.finished",
    toolCallId: "tc-personal-doc",
    tool: "doc.create",
    outcome: "ok",
    artifact: {
      path: "artifacts/harness/r1/summary.docx",
      title: "Сводка Q4",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      doc: { pageCount: 3, wordCount: 920, sectionsCount: 3, fidelity: "lossless", visualStatus: "passed" },
    },
  });

  await expect(t.page.getByTestId("artifact-doc-meta")).toContainText("Word · 3 стр. · 920 слов");
  await expect(t.page.getByTestId("artifact-doc-status")).toContainText("Проверено");

  const dialogMain = t.page.getByTestId("dialog-main");
  const fullLeftWidth = (await dialogMain.boundingBox())!.width;

  await t.page.getByTestId("artifact").click();
  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible();
  await expect(pane).toHaveAttribute("data-docx-editor", "true");
  await expect(t.page.getByTestId("docx-sheet")).toBeVisible();

  await expect(t.page.getByTestId("docx-outline")).toHaveCount(0);

  // Strictly inline 60% split view: no modal dialogs or fixed inset-0 overlays
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(t.page.locator(".fixed.inset-0")).toHaveCount(0);
  await expect(t.page.locator(".preview-surface")).toHaveAttribute("data-phase", "open");
  const paneBox = (await pane.boundingBox())!;
  const leftBox = (await dialogMain.boundingBox())!;
  const totalWidth = paneBox.width + leftBox.width;
  expect(paneBox.width / totalWidth).toBeGreaterThan(0.55);
  expect(paneBox.width / totalWidth).toBeLessThan(0.65);

  // "Доработать с агентом" prefills left composer without closing editor
  await t.page.getByTestId("docx-revise-with-agent").click();
  await expect(t.page.getByTestId("input")).toHaveValue(/artifacts\/harness\/r1\/summary\.docx/);
  await expect(pane).toBeVisible();

  // Artifact default primary save: "Сохранить в docs/" switches path to docs/summary.docx
  await t.page.getByTestId("docx-save-to-docs").click();
  await expect(t.page.getByTestId("md-preview-path")).toHaveText("docs/summary.docx");
  await expect(t.page.getByTestId("docx-save-status")).toBeVisible();
  expect(gw.getFile("docs/summary.docx")).toBeDefined();

  const updated = createBlueprintFromTemplate("report", "После правки агента");
  const changed = await compileDocx({ ...updated, headerFooter: { ...updated.headerFooter, headerText: "Редакция агента" } });
  gw.putFile("docs/summary.docx", changed.bytes);
  gw.publishExtended(USER, {
    type: "tool.finished", toolCallId: "tc-docx-edit", tool: "doc.edit@1", outcome: "ok",
    artifact: { path: "docs/summary.docx", title: "После правки агента",
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  });
  await expect(t.page.getByTestId("docx-header-input")).toHaveValue("Редакция агента");

  // Close restores left pane width
  await t.page.getByTestId("md-preview-close").click();
  await expect(pane).toHaveCount(0);
  const restoredWidth = (await dialogMain.boundingBox())!.width;
  expect(restoredWidth).toBeGreaterThan(fullLeftWidth - 10);
});

test("e2e: Новый документ Word, редактирование, Ctrl+S, защита несохранённых правок, Escape и конфликт версий", async () => {
  await t.page.getByTestId("nav-files").click();
  await t.page.getByTestId("space-section-docs").click();

  await t.page.getByTestId("space-new-docx").click();
  await t.page.getByTestId("space-new-docx-name").fill("План Q4");
  await t.page.getByTestId("space-new-docx-template").selectOption("report");
  await t.page.getByTestId("space-new-docx-submit").click();

  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible();
  await expect(t.page.getByTestId("docx-sheet")).toBeVisible();
  await expect(t.page.getByTestId("md-preview-path")).toHaveText("docs/plan-q4.docx");

  // Page setup, header/footer, table, callout, page break
  await t.page.getByTestId("docx-page-setup-toggle").click();
  await t.page.getByTestId("docx-page-size").selectOption("Letter");
  await t.page.getByTestId("docx-page-orientation").selectOption("landscape");
  await t.page.getByTestId("docx-page-margins").selectOption("wide");
  await t.page.getByTestId("docx-page-theme").selectOption("legal");
  await t.page.getByTestId("docx-header-input").fill("Колонтитул Q4");
  await t.page.getByTestId("docx-btn-page-break").click();

  // Zero inline style attributes inside the editor
  const inlineStyleCount = await pane.locator("[style]").count();
  expect(inlineStyleCount).toBe(0);

  // Save with Ctrl+S
  await t.page.keyboard.press("Control+s");
  await expect(t.page.getByTestId("docx-save-status")).toBeVisible();

  const savedFile = gw.getFile("docs/plan-q4.docx");
  expect(savedFile).toBeDefined();
  const parsed = await parseDocx(savedFile!.bytes);
  expect(parsed.fidelity).toBe("lossless");
  expect(parsed.blueprint.page).toEqual({ size: "Letter", orientation: "landscape", margins: "wide" });
  expect(parsed.blueprint.theme).toBe("legal");
  expect(parsed.blueprint.headerFooter.headerText).toBe("Колонтитул Q4");

  // Simulate server concurrent edit -> version conflict banner -> Overwrite
  const serverCompiled = await compileDocx(createBlueprintFromTemplate("blank", "Версия агента"));
  gw.putFile("docs/plan-q4.docx", serverCompiled.bytes);

  await t.page.getByTestId("docx-header-input").fill("Моя правка после конфликта");
  await t.page.getByTestId("docx-save").click();
  await expect(t.page.getByTestId("docx-conflict-banner")).toBeVisible();
  await expect(t.page.getByTestId("docx-header-input")).toHaveValue("Моя правка после конфликта");

  await t.page.getByTestId("docx-conflict-overwrite").click();
  await expect(t.page.getByTestId("docx-conflict-banner")).toHaveCount(0);
  await expect(t.page.getByTestId("docx-save-status")).toBeVisible();

  // Unsaved-changes guard & Escape when search palette is open
  await t.page.getByTestId("docx-header-input").fill("Несохранённый текст");
  await t.page.keyboard.press("Control+k");
  await expect(t.page.getByTestId("workspace-search-dialog")).toBeVisible();
  await t.page.keyboard.press("Escape");
  await expect(t.page.getByTestId("workspace-search-dialog")).toHaveCount(0);
  // Editor stays open after closing search palette with Escape
  await expect(pane).toBeVisible();

  // Close with unsaved changes opens inline guard (no window.confirm)
  await t.page.getByTestId("md-preview-close").click();
  await expect(t.page.getByTestId("docx-unsaved-guard")).toBeVisible();
  await t.page.getByTestId("docx-unsaved-discard").click();
  await expect(pane).toHaveCount(0);
});

test("e2e: Глобальный поиск Cmd/Ctrl+K -> внешний импортированный DOCX с подсветкой и Сохранить как копию", async () => {
  await t.page.keyboard.press("Control+k");
  await t.page.getByTestId("workspace-search-input").fill(SEARCH_SENTINEL);
  const hit = t.page.getByTestId("search-hit").first();
  await expect(hit).toBeVisible();
  await hit.click();

  await expect(t.page.getByTestId("workspace-search-dialog")).toHaveCount(0);
  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible();
  await expect(t.page.getByTestId("docx-sheet")).toBeVisible();
  await expect(t.page.locator('[data-search-match="true"]').first()).toContainText(SEARCH_SENTINEL);

  // Amber import warning banner lists warnings & saves copy to docs/external-edited.docx
  await expect(t.page.getByTestId("docx-import-warning-banner")).toBeVisible();
  await expect(t.page.locator('[data-warning="comments"]')).toBeVisible();
  await expect(t.page.locator('[data-warning="track_changes"]')).toBeVisible();
  await expect(t.page.locator('[data-warning="macros"]')).toBeVisible();

  await t.page.getByTestId("docx-import-save-copy").click();
  await expect(t.page.getByTestId("md-preview-path")).toHaveText("docs/external-edited.docx");
  await expect(t.page.getByTestId("docx-import-warning-banner")).toHaveCount(0);
  expect(gw.getFile("docs/external-edited.docx")).toBeDefined();

  // Print action calls window.print without error
  await t.page.evaluate(() => {
    (window as unknown as { __printed: number }).__printed = 0;
    window.print = () => {
      (window as unknown as { __printed: number }).__printed += 1;
    };
  });
  await t.page.getByTestId("docx-print").click();
  const printed = await t.page.evaluate(() => (window as unknown as { __printed: number }).__printed);
  expect(printed).toBe(1);

  await t.page.getByTestId("md-preview-close").click();
  await expect(pane).toHaveCount(0);
});

test("e2e: Роль viewer в совместном пространстве и нулевые нарушения CSP", async () => {
  // Open editor space thread and verify artifact opens in 60% split pane
  await t.page.locator(`[data-space-id="${SPACE_EDITOR}"]`).click();
  await expect(t.page.getByTestId("artifact")).toBeVisible();
  await t.page.getByTestId("artifact").click();
  await expect(t.page.getByTestId("docx-sheet")).toBeVisible();
  await expect(t.page.getByTestId("docx-revise-with-agent")).toBeVisible();
  await t.page.getByTestId("md-preview-close").click();

  // Switch to viewer space -> Files -> docs/ -> no "Новый документ Word", read-only badge, no toolbar
  await t.page.locator(`[data-space-id="${SPACE_VIEWER}"]`).click();
  await t.page.getByTestId("space-tab-files").click();
  await t.page.getByTestId("space-section-docs").click();
  await expect(t.page.getByTestId("space-new-docx")).toHaveCount(0);

  await t.page.getByTestId("space-open").first().click();
  await expect(t.page.getByTestId("docx-sheet")).toBeVisible();
  await expect(t.page.getByTestId("editor-readonly-badge")).toContainText("Только чтение");
  await expect(t.page.getByTestId("docx-toolbar")).toHaveCount(0);
  await expect(t.page.getByTestId("docx-revise-with-agent")).toHaveCount(0);
  await expect(t.page.getByTestId("docx-download")).toBeVisible();
  await expect(t.page.getByTestId("docx-print")).toBeVisible();

  // Assert ZERO CSP violations across the entire Electron session
  const domCspViolations = await t.page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
  expect(cspViolations).toEqual([]);
  expect(domCspViolations).toEqual([]);
});
