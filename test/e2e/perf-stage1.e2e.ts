import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";
import { launchApp, type LaunchedApp } from "./app.js";

const USER = "user:42";
const SMALL_MD = "# Отчёт этапа 1\n\nКорректное превью в правой 60% панели.\n";

let gw: MockGateway;
let cortex: MockCortex;
let httpServer: HttpServer;
let httpPort = 0;
let t: LaunchedApp;
let caFile: string;
let hugeBytesStreamed = 0;
const cspViolations: string[] = [];
const consoleErrors: string[] = [];

test.beforeAll(async () => {
  httpServer = createHttpServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/report.md") {
      const body = Buffer.from(SMALL_MD, "utf8");
      res.writeHead(200, { "content-type": "text/markdown; charset=utf-8", "content-length": String(body.byteLength) });
      res.end(body);
      return;
    }
    if (u.pathname === "/huge.md") {
      // Chunked 25 MiB stream with NO Content-Length header to verify streaming abort at 2 MiB.
      hugeBytesStreamed = 0;
      res.writeHead(200, { "content-type": "text/markdown; charset=utf-8" });
      const chunk = Buffer.alloc(256 * 1024, 0x61);
      let sent = 0;
      const target = 25 * 1024 * 1024;
      let closed = false;
      let timer: NodeJS.Timeout | undefined;
      res.on("close", () => {
        closed = true;
        if (timer) clearTimeout(timer);
      });
      const pump = () => {
        if (closed || res.destroyed) return;
        if (sent >= target) {
          res.end();
          return;
        }
        sent += chunk.byteLength;
        hugeBytesStreamed = sent;
        if (res.write(chunk)) {
          timer = setTimeout(pump, 2);
        } else {
          res.once("drain", pump);
        }
      };
      pump();
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  httpPort = (httpServer.address() as AddressInfo).port;

  gw = await startMockGateway();
  cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);

  gw.onRawMessage = (_sender, m, reply) => {
    const requestId = typeof m.requestId === "string" ? m.requestId : "r-0";
    if (m.type === "files.list") {
      reply({
        type: "files.listing",
        requestId,
        files: [
          {
            path: "docs/report.md",
            size: Buffer.byteLength(SMALL_MD, "utf8"),
            mediaType: "text/markdown; charset=utf-8",
            createdAt: "2026-12-17T10:00:00.000Z",
            author: { user: USER },
          },
          {
            path: "docs/huge.md",
            size: 25 * 1024 * 1024,
            mediaType: "text/markdown; charset=utf-8",
            createdAt: "2026-12-17T10:00:00.000Z",
            author: { user: USER },
          },
        ],
      });
      return;
    }
    if (m.type === "files.download") {
      const path = typeof m.path === "string" ? m.path : "";
      if (path === "docs/report.md" || path === "docs/huge.md") {
        const endpoint = path === "docs/report.md" ? "/report.md" : "/huge.md";
        reply({
          type: "files.download.ready",
          requestId,
          url: `http://127.0.0.1:${httpPort}${endpoint}`,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
      }
    }
  };

  const dir = mkdtempSync(join(tmpdir(), "mb-s1-ca-"));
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
    if (msg.type() === "error") consoleErrors.push(txt);
  });
  t.page.on("pageerror", (err) => {
    consoleErrors.push(err.message);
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
  await new Promise<void>((r) => httpServer?.close(() => r()));
});

test("Stage 1 E2E: отсутствие <video> в сайдбаре, 0 inline style и 0 нарушений CSP на основном экране", async () => {
  const sidebarVideos = await t.page.locator("aside video").count();
  const totalVideos = await t.page.locator("video").count();
  const appInlineStyles = await t.page.evaluate(() =>
    Array.from(document.querySelectorAll("[style]")).filter((el) => el.tagName.toLowerCase() !== "next-route-announcer" && !el.closest("next-route-announcer")).length,
  );
  const pageCsp = await t.page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);

  expect(sidebarVideos).toBe(0);
  expect(totalVideos).toBe(0);
  expect(appInlineStyles).toBe(0);
  expect(pageCsp).toEqual([]);
  expect(cspViolations).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test("Stage 1 E2E: стриминг 50 assistant.delta не вызывает дисковую бурю курсора, а assistant.message немедленно сбрасывает курсор", async () => {
  const findCursorFile = (): string | undefined => {
    const entry = readdirSync(t.userData).find((f) => f.startsWith("cursor-") && !f.endsWith(".tmp"));
    return entry ? join(t.userData, entry) : undefined;
  };

  // Emit 50 rapid streaming deltas and observe inode changes (each atomic writeFile+rename allocates a new inode).
  const inodes = new Set<number>();
  const sampleInode = () => {
    const cf = findCursorFile();
    if (!cf) return;
    try {
      inodes.add(statSync(cf).ino);
    } catch {
      // file being renamed
    }
  };

  sampleInode();
  for (let i = 1; i <= 50; i += 1) {
    gw.publish(USER, { type: "assistant.delta", responseId: "resp-s1", text: `w${i} ` });
    if (i % 10 === 0) sampleInode();
  }
  await expect(t.page.getByTestId("msg-assistant").last()).toContainText("w50");
  sampleInode();

  // During the burst (< debounce window), disk writes remain coalesced (<= 2 inodes including any initial file).
  expect(inodes.size).toBeLessThanOrEqual(2);

  // Final assistant.message flushes immediately to disk.
  const finalEv = gw.publish(USER, { type: "assistant.message", responseId: "resp-s1", text: "Итоговый ответ этапа 1." });
  await expect(t.page.getByTestId("msg-assistant").last()).toHaveAttribute("data-final", "true");

  await expect
    .poll(() => {
      const cf = findCursorFile();
      if (!cf) return "";
      try {
        const parsed = JSON.parse(readFileSync(cf, "utf8")) as { cursors?: Record<string, string> };
        return parsed.cursors?.personal ?? "";
      } catch {
        return "";
      }
    })
    .toBe(finalEv.cursor);
});

test("Stage 1 E2E: 60% сплит-превью <= 2 МБ без модалок/inline style и потоковая ошибка too_large > 2 МБ", async () => {
  // Verify oversized >2 MiB chunked stream is aborted with too_large well below 25 MiB.
  const hugeResult = await t.page.evaluate(async () => {
    return (
      window as unknown as {
        megabrain: { readSpaceMarkdown: (p: string) => Promise<{ ok: boolean; error?: { code: string } }> };
      }
    ).megabrain.readSpaceMarkdown("docs/huge.md");
  });
  expect(hugeResult.ok).toBe(false);
  expect(hugeResult.error?.code).toBe("too_large");
  expect(hugeBytesStreamed).toBeLessThan(8 * 1024 * 1024);

  // Open <= 2 MiB Markdown file in right-side 60% split pane via Files navigation.
  await t.page.getByTestId("nav-files").click();
  const reportRow = t.page.locator('[data-testid="space-file"]').filter({ hasText: "report.md" });
  await expect(reportRow).toBeVisible();
  await reportRow.getByTestId("space-open").click();

  const pane = t.page.getByTestId("file-preview-pane");
  await expect(pane).toBeVisible();
  await expect(pane).toContainText("Корректное превью в правой 60% панели.");
  const paneClass = (await pane.getAttribute("class")) ?? "";
  expect(paneClass).toContain("w-[60%]");
  expect(await t.page.locator('[role="dialog"]').count()).toBe(0);
  expect(await pane.locator("[style]").count()).toBe(0);

  // Close preview pane and verify zero CSP/console errors.
  await pane.getByRole("button", { name: /Закрыть/i }).click();
  await expect(pane).toBeHidden();
  const pageCsp = await t.page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
  expect(pageCsp).toEqual([]);
  expect(cspViolations).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
