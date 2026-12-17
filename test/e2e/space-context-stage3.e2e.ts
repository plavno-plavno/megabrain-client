import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { ContextMember, ContextShareRecord, NamedContextDetail } from "../../src/shared/context.js";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const USER = "user:42";
const SPACE_A = "spc_ctx3_a";
const SPACE_B = "spc_ctx3_b";
const THREAD_A = "thr_a_pricing";
const THREAD_B = "thr_b_compare";
const SNAP_ISO = "2026-12-14T10:00:00.000Z";
const ML_JARGON_RE = /\b(vlm|ocr|rag)\b|вектор|чанк|эмбеддинг/i;

let gw: MockGateway;
let cortex: MockCortex;
let t: LaunchedApp;
let caFile: string;
const cspViolations: string[] = [];
const blockRequests: Array<{ path: string; spaceId?: string; sourceScope?: string; versionId?: string }> = [];

test.beforeAll(async () => {
  gw = await startMockGateway();
  await gw.configureFiles({ enabled: true });
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  cortex.spaces.set(SPACE_A, {
    id: SPACE_A,
    slug: "romashka-q4",
    title: "Q4 Ромашка",
    description: "Тендер и договоры",
    status: "active",
    members: [{ userId: USER, name: "Елена", email: "elena@acme.test", role: "owner" }],
    agents: [{ agentId: "sales-report", title: "Аналитик", status: "active" }],
    connections: [],
  });

  cortex.spaces.set(SPACE_B, {
    id: SPACE_B,
    slug: "procurement",
    title: "Закупки",
    description: "Сравнение поставщиков",
    status: "active",
    members: [{ userId: USER, name: "Елена", email: "elena@acme.test", role: "editor" }],
    agents: [{ agentId: "sales-report", title: "Аналитик", status: "active" }],
    connections: [],
  });

  gw.putFile("docs/contract.pdf", "%PDF-1.4\n", { spaceId: SPACE_A, mediaType: "application/pdf" });
  gw.putFile("docs/temp.pdf", "%PDF-1.4\n", { spaceId: SPACE_A, mediaType: "application/pdf" });

  // Seed thread in Space B with a citation from the shared snapshot context
  gw.publishThread(SPACE_B, THREAD_B, {
    type: "assistant.message",
    responseId: "resp-stage3-1",
    author: { kind: "agent", id: "harness", name: "Оркестратор" },
    text: "По условиям договора из переданного снимка базовая цена составляет 100 рублей [1].",
    citations: [
      {
        index: 1,
        citationId: "cit-shared-1",
        sourceId: "docs/contract.pdf",
        scope: `shared:${SPACE_A}`,
        spaceId: SPACE_A,
        filePath: "docs/contract.pdf",
        versionId: "v1",
        contextId: "ctx_1",
        title: "contract.pdf",
        sectionPath: "Стр. 1",
        snippet: "Базовая цена 100 рублей зафиксирована на момент снимка.",
        anchor: { kind: "pdf", page: 1, quote: "100 рублей" },
      },
    ],
  });

  const contexts = new Map<string, NamedContextDetail>();
  let nextCtxSeq = 1;
  let nextShareSeq = 1;

  gw.onRawMessage = (_sender, m, reply) => {
    const reqId = String(m.requestId ?? "");
    if (m.type === "threads.list") {
      const sid = String(m.spaceId);
      reply({
        type: "threads.listing",
        requestId: reqId,
        spaceId: sid,
        threads:
          sid === SPACE_A
            ? [{ id: THREAD_A, spaceId: SPACE_A, title: "#pricing", updatedAt: SNAP_ISO, messageCount: 0 }]
            : [{ id: THREAD_B, spaceId: SPACE_B, title: "#compare", updatedAt: SNAP_ISO, messageCount: 1 }],
      });
      return;
    }
    if (m.type === "spaces.unread.sync") {
      reply({ type: "spaces.unread.snapshot", requestId: reqId, spaces: [] });
      return;
    }
    if (m.type === "contexts.list") {
      const sid = typeof m.spaceId === "string" ? m.spaceId : undefined;
      const includeShared = m.includeShared === true;
      const list = [];
      for (const ctx of contexts.values()) {
        if (sid && ctx.spaceId === sid) {
          list.push({ ...ctx, members: undefined, shares: undefined, readOnly: undefined });
        } else if (includeShared && sid) {
          const share = (ctx.shares ?? []).find((s) => !s.revokedAt && s.targetType === "space" && s.targetId === sid);
          if (share) {
            list.push({
              ...ctx,
              members: undefined,
              shares: undefined,
              readOnly: undefined,
              sharedVia: {
                shareId: share.id,
                mode: share.mode,
                ...(share.snapshotId ? { snapshotId: share.snapshotId } : {}),
                ...(share.snapshotAt ? { snapshotAt: share.snapshotAt } : {}),
                targetType: share.targetType,
                targetId: share.targetId,
                grantedBy: share.grantedBy,
              },
            });
          }
        }
      }
      reply({ type: "contexts.listing", requestId: reqId, contexts: list });
      return;
    }
    if (m.type === "contexts.active") {
      const sid = typeof m.spaceId === "string" ? m.spaceId : undefined;
      const items = [];
      if (sid) {
        for (const ctx of contexts.values()) {
          const share = (ctx.shares ?? []).find((s) => !s.revokedAt && s.targetType === "space" && s.targetId === sid);
          if (share) {
            items.push({
              kind: "named",
              id: ctx.id,
              contextId: ctx.id,
              shareId: share.id,
              label: ctx.name,
              mode: share.mode,
              ...(share.snapshotAt ? { snapshotAt: share.snapshotAt } : {}),
              memberCount: ctx.members.length,
              sourceScope: ctx.scopeId,
            });
          }
        }
      }
      reply({
        type: "contexts.active.result",
        requestId: reqId,
        items,
        hasDepartmentContext: false,
        hasCompanyContext: false,
      });
      return;
    }
    if (m.type === "contexts.create") {
      const sid = typeof m.spaceId === "string" ? m.spaceId : undefined;
      const id = `ctx_${nextCtxSeq++}`;
      const created: NamedContextDetail = {
        id,
        level: sid ? "space" : "personal",
        scopeId: sid ? `shared:${sid}` : `personal:${USER}`,
        ...(sid ? { spaceId: sid } : {}),
        name: String(m.name),
        description: typeof m.description === "string" ? m.description : "",
        isDefault: false,
        verified: false,
        memberCount: 0,
        shareCount: 0,
        createdBy: USER,
        updatedAt: SNAP_ISO,
        members: [],
        shares: [],
        readOnly: false,
      };
      contexts.set(id, created);
      reply({ type: "contexts.created", requestId: reqId, context: created });
      return;
    }
    if (m.type === "contexts.get") {
      const ctxId = String(m.contextId);
      const sid = typeof m.spaceId === "string" ? m.spaceId : undefined;
      const ctx = contexts.get(ctxId);
      if (!ctx) {
        reply({ type: "error", code: "not_found", message: "context not found", ref: reqId });
        return;
      }
      const isOwnerSpace = Boolean(sid && ctx.spaceId === sid);
      const share = !isOwnerSpace && sid
        ? (ctx.shares ?? []).find((s) => !s.revokedAt && s.targetType === "space" && s.targetId === sid)
        : undefined;
      const members =
        share?.mode === "snapshot"
          ? ctx.members.map((mem) => ({ ...mem, pinnedVersion: "v1" }))
          : ctx.members;
      reply({
        type: "contexts.detail",
        requestId: reqId,
        context: {
          ...ctx,
          members,
          ...(isOwnerSpace
            ? { shares: (ctx.shares ?? []).filter((s) => !s.revokedAt), readOnly: false }
            : {
                shares: undefined,
                readOnly: true,
                ...(share
                  ? {
                      sharedVia: {
                        shareId: share.id,
                        mode: share.mode,
                        ...(share.snapshotId ? { snapshotId: share.snapshotId } : {}),
                        ...(share.snapshotAt ? { snapshotAt: share.snapshotAt } : {}),
                        targetType: share.targetType,
                        targetId: share.targetId,
                        grantedBy: share.grantedBy,
                      },
                    }
                  : {}),
              }),
        },
      });
      return;
    }
    if (m.type === "contexts.members.add") {
      const ctxId = String(m.contextId);
      const ctx = contexts.get(ctxId);
      if (!ctx) return;
      const incoming = Array.isArray(m.members) ? (m.members as Array<{ refType: ContextMember["refType"]; refId: string; label?: string }>) : [];
      const added: ContextMember[] = incoming.map((x) => ({
        refType: x.refType,
        refScope: ctx.scopeId,
        refId: x.refId,
        ...(x.label ? { label: x.label } : {}),
        addedBy: USER,
        addedAt: SNAP_ISO,
      }));
      const nextMembers = [...ctx.members, ...added];
      contexts.set(ctxId, { ...ctx, members: nextMembers, memberCount: nextMembers.length });
      reply({ type: "contexts.members.updated", requestId: reqId, contextId: ctxId, members: nextMembers });
      return;
    }
    if (m.type === "contexts.members.remove") {
      const ctxId = String(m.contextId);
      const ctx = contexts.get(ctxId);
      if (!ctx) return;
      const nextMembers = ctx.members.filter(
        (x) => !(x.refType === m.refType && x.refScope === m.refScope && x.refId === m.refId),
      );
      contexts.set(ctxId, { ...ctx, members: nextMembers, memberCount: nextMembers.length });
      reply({ type: "contexts.members.updated", requestId: reqId, contextId: ctxId, members: nextMembers });
      return;
    }
    if (m.type === "contexts.share") {
      const ctxId = String(m.contextId);
      const ctx = contexts.get(ctxId);
      if (!ctx) return;
      const mode = m.mode === "snapshot" ? "snapshot" : "live";
      const share: ContextShareRecord = {
        id: `shr_${nextShareSeq++}`,
        contextId: ctxId,
        mode,
        ...(mode === "snapshot" ? { snapshotId: "snap_1", snapshotAt: SNAP_ISO } : {}),
        targetType: m.targetType as ContextShareRecord["targetType"],
        targetId: String(m.targetId),
        permissions: ["search", "read"],
        canReshare: false,
        grantedBy: USER,
        createdAt: SNAP_ISO,
      };
      const nextShares = [...(ctx.shares ?? []), share];
      contexts.set(ctxId, { ...ctx, shares: nextShares, shareCount: nextShares.filter((s) => !s.revokedAt).length });
      reply({ type: "contexts.shared", requestId: reqId, share });
      return;
    }
    if (m.type === "contexts.share.revoke") {
      const ctxId = String(m.contextId);
      const shareId = String(m.shareId);
      const ctx = contexts.get(ctxId);
      if (!ctx) return;
      const nextShares = (ctx.shares ?? []).map((s) => (s.id === shareId ? { ...s, revokedAt: SNAP_ISO } : s));
      contexts.set(ctxId, { ...ctx, shares: nextShares, shareCount: nextShares.filter((s) => !s.revokedAt).length });
      reply({ type: "contexts.share.revoked", requestId: reqId, contextId: ctxId, shareId });
      return;
    }
    if (m.type === "context.blocks") {
      blockRequests.push({
        path: String(m.path),
        ...(typeof m.spaceId === "string" ? { spaceId: m.spaceId } : {}),
        ...(typeof m.sourceScope === "string" ? { sourceScope: m.sourceScope } : {}),
        ...(typeof m.versionId === "string" ? { versionId: m.versionId } : {}),
      });
      reply({
        type: "context.blocks.result",
        requestId: reqId,
        path: String(m.path),
        mediaType: "application/pdf",
        totalPages: 2,
        blocks: [
          {
            blockIndex: 0,
            parentId: "p1",
            sectionPath: "Стр. 1",
            text: "Базовая цена 100 рублей зафиксирована на момент снимка.",
            anchor: { kind: "pdf", page: 1 },
          },
          {
            blockIndex: 1,
            parentId: "p2",
            sectionPath: "Стр. 2",
            text: "Условия поставки и оплаты.",
            anchor: { kind: "pdf", page: 2 },
          },
        ],
      });
      return;
    }
  };

  caFile = join(mkdtempSync(join(tmpdir(), "mb-ctx3-ca-")), "ca.pem");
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

test("Stage 3: named context creation, snapshot sharing, ContextBar, 60% split preview without dialogs, revocation, and 0 CSP errors", async () => {
  // 1. Personal chat renders ContextBar without ML jargon and hides empty Department level
  const personalBar = t.page.getByTestId("context-bar");
  await expect(personalBar).toBeVisible({ timeout: 10_000 });
  await expect(personalBar).toContainText("Этот чат");
  await expect(personalBar).toContainText("Мои файлы");
  await expect(t.page.getByTestId("context-chip-department")).toHaveCount(0);
  expect((await personalBar.textContent()) ?? "").not.toMatch(ML_JARGON_RE);

  // 2. Open Space A -> «Контексты» tab -> create «Тендер Ромашка» -> add docs/contract.pdf
  await t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_A}"]`).click();
  await expect(t.page.getByTestId("space-tab-contexts")).toBeVisible({ timeout: 10_000 });
  await t.page.getByTestId("space-tab-contexts").click();
  await expect(t.page.getByTestId("space-contexts")).toBeVisible({ timeout: 10_000 });

  await t.page.getByTestId("context-create-toggle").click();
  await t.page.getByTestId("context-create-name").fill("Тендер Ромашка");
  await t.page.getByTestId("context-create-description").fill("Договоры поставки");
  await t.page.getByTestId("context-create-submit").click();
  await expect(t.page.getByTestId("context-detail-name")).toHaveText("Тендер Ромашка", { timeout: 10_000 });

  await expect(t.page.getByTestId("context-add-file-select")).toBeVisible({ timeout: 10_000 });
  await t.page.getByTestId("context-add-file-select").selectOption("docs/contract.pdf");
  await t.page.getByTestId("context-add-file-submit").click();
  const memberFileBtn = t.page.locator('[data-testid="context-member-open-file"][data-file-path="docs/contract.pdf"]');
  await expect(memberFileBtn).toBeVisible({ timeout: 10_000 });

  // 3. Click file member inside «Контексты» tab -> opens right-side 60% FilePreviewPane with 0 dialogs & interactive left pane
  await memberFileBtn.click();
  const previewPane = t.page.getByTestId("file-preview-pane");
  await expect(previewPane).toBeVisible({ timeout: 10_000 });
  await expect(previewPane).toHaveClass(/w-\[60%\]/);
  await expect(previewPane.getByTestId("pdf-page-text")).toContainText("Базовая цена 100 рублей");
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(t.page.getByTestId("space-contexts-main")).toBeVisible();
  await t.page.getByTestId("md-preview-close").click();
  await expect(previewPane).toHaveCount(0);

  // 4. Share «Тендер Ромашка» as a Snapshot to Space B («Закупки»)
  await t.page.getByTestId("context-share-btn").click();
  const shareDialog = t.page.getByTestId("share-context-dialog");
  await expect(shareDialog).toBeVisible({ timeout: 10_000 });
  expect((await shareDialog.textContent()) ?? "").not.toMatch(ML_JARGON_RE);
  await t.page.getByTestId("share-target-space").selectOption(SPACE_B);
  await t.page.getByTestId("share-mode-snapshot").click();
  await t.page.getByTestId("share-context-submit").click();
  await expect(shareDialog).toHaveCount(0);
  await expect(t.page.getByTestId("context-share-item")).toHaveCount(1, { timeout: 10_000 });

  // 5. Switch to Space B -> thread #compare -> verify ContextBar shows snapshot badge, hides empty Department, zero ML jargon
  await t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_B}"]`).click();
  await expect(t.page.getByTestId("space-thread")).toBeVisible({ timeout: 10_000 });
  const threadBar = t.page.getByTestId("context-bar");
  await expect(threadBar.getByTestId("context-chip-named")).toContainText("Тендер Ромашка · снимок от 14.12", { timeout: 10_000 });
  await expect(threadBar).toContainText("Тред");
  await expect(threadBar).toContainText("Закупки");
  await expect(threadBar.getByTestId("context-chip-department")).toHaveCount(0);
  expect((await threadBar.textContent()) ?? "").not.toMatch(ML_JARGON_RE);

  // 6. Click shared-context citation [1] in #compare -> opens 60% FilePreviewPane with sourceScope & versionId, 0 dialogs
  const agentMsg = t.page.getByTestId("thread-msg-agent").first();
  await expect(agentMsg).toBeVisible({ timeout: 10_000 });
  await agentMsg.locator('[data-testid="citation-chip"][data-citation-index="1"]').click();
  await expect(previewPane).toBeVisible({ timeout: 10_000 });
  await expect(previewPane).toHaveClass(/w-\[60%\]/);
  await expect(previewPane.locator('mark[data-search-match="true"]').first()).toHaveText("100 рублей");
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);
  expect(
    blockRequests.some(
      (r) => r.path === "docs/contract.pdf" && r.spaceId === SPACE_B && r.sourceScope === `shared:${SPACE_A}` && r.versionId === "v1",
    ),
  ).toBe(true);

  // Left chat pane stays interactive while preview is open
  const threadInput = t.page.getByTestId("thread-input");
  await threadInput.fill("Проверила снимок договора");
  await expect(threadInput).toHaveValue("Проверила снимок договора");
  await t.page.getByTestId("md-preview-close").click();

  // 7. Space B «Контексты» tab shows incoming read-only context and opens its file in w-[60%] preview
  await t.page.getByTestId("space-tab-contexts").click();
  await expect(t.page.getByTestId("context-shared-item")).toContainText("Тендер Ромашка", { timeout: 10_000 });
  await t.page.getByTestId("context-shared-item").click();
  await expect(t.page.getByTestId("context-share-btn")).toHaveCount(0);
  await expect(t.page.getByTestId("context-member-remove")).toHaveCount(0);
  await t.page.getByTestId("context-member-open-file").click();
  await expect(previewPane).toBeVisible({ timeout: 10_000 });
  await expect(previewPane).toHaveClass(/w-\[60%\]/);
  await expect(t.page.locator('[role="dialog"]')).toHaveCount(0);
  await t.page.getByTestId("md-preview-close").click();

  // 8. Switch back to Space A -> revoke share -> verify it disappears in Space A and Space B ContextBar
  await t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_A}"]`).click();
  await t.page.getByTestId("space-tab-contexts").click();
  await expect(t.page.getByTestId("context-share-revoke")).toBeVisible({ timeout: 10_000 });
  await t.page.getByTestId("context-share-revoke").click();
  await expect(t.page.getByTestId("context-share-item")).toHaveCount(0, { timeout: 10_000 });

  await t.page.locator(`[data-testid="space-nav-item"][data-space-id="${SPACE_B}"]`).click();
  await expect(t.page.getByTestId("space-thread")).toBeVisible({ timeout: 10_000 });
  await expect(t.page.getByTestId("context-bar").getByTestId("context-chip-named")).toHaveCount(0, { timeout: 10_000 });

  // 9. Zero CSP violations throughout the entire Stage 3 E2E session
  const domCsp = await t.page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations);
  expect([...cspViolations, ...domCsp]).toEqual([]);
});
