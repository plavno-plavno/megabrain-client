import { createServer, type Server } from "node:http";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTool } from "../../src/executor/run.js";
import { ByteLruCache } from "../../src/main/byte-lru-cache.js";
import { SpaceActions } from "../../src/main/space-actions.js";
import { SpaceFiles } from "../../src/main/space-files.js";
import { compileDocx, createBlueprintFromTemplate } from "../../src/shared/docx-kit/index.js";
import type { RunRequest } from "../../src/shared/executor-protocol.js";
import { minimalPdf, minimalXlsx } from "../fixtures/docs.js";

describe("ExecutorHost document parsing (DOCX/XLSX/PDF via Uint8Array) + ByteLruCache integration", () => {
  let server: Server;
  let baseUrl = "";
  let dir = "";
  const store = new Map<string, Uint8Array>();
  let httpHits = 0;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "mb-int-exec-docs-"));
    store.clear();
    httpHits = 0;
    server = createServer((req, res) => {
      httpHits += 1;
      const key = decodeURIComponent((req.url ?? "/").slice(1));
      const data = store.get(key);
      if (!data) {
        res.statusCode = 404;
        res.end("not found");
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-length", String(data.byteLength));
      res.end(Buffer.from(data));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (!addr || typeof addr === "string") throw new Error("failed to bind");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });

  it("parses DOCX/XLSX/PDF through executor runTool with Uint8Array and caches downloads in RAM without disk writes", async () => {
    const bp = createBlueprintFromTemplate("blank", "Интеграционный документ");
    const docxCompiled = await compileDocx(bp);
    const xlsxBuf = await minimalXlsx([
      ["Отдел", "Бюджет"],
      ["R&D", 500000],
    ]);
    const pdfBuf = minimalPdf("Integration PDF Page");

    store.set("docs/int.docx", docxCompiled.bytes);
    store.set("docs/int.xlsx", new Uint8Array(xlsxBuf));
    store.set("docs/int.pdf", new Uint8Array(pdfBuf));

    const runs: Omit<RunRequest, "id">[] = [];
    const sf: SpaceFiles = new SpaceFiles({
      send: (m) => {
        const id = m.requestId as string;
        queueMicrotask(() => {
          if (m.type === "files.download") {
            sf.onRaw({
              type: "files.download.ready",
              requestId: id,
              url: `${baseUrl}/${encodeURIComponent(m.path as string)}`,
              expiresAt: "2099-01-01T00:00:00Z",
            });
          } else if (m.type === "files.write") {
            const bytes =
              m.encoding === "base64"
                ? new Uint8Array(Buffer.from(m.content as string, "base64"))
                : new TextEncoder().encode(m.content as string);
            store.set(m.path as string, bytes);
            sf.onRaw({
              type: "files.written",
              requestId: id,
              file: {
                path: m.path,
                size: bytes.byteLength,
                mediaType: m.mediaType ?? "application/octet-stream",
                createdAt: "2026-12-18T00:00:00Z",
                author: { user: "user:1" },
              },
            });
          } else if (m.type === "context.table" || m.type === "context.blocks") {
            sf.onError({ code: "unavailable", message: "fallback to executor", ref: id });
          }
        });
        return true;
      },
      executor: {
        request: async (m) => {
          runs.push(m);
          return runTool({ ...m, id: `exec-${runs.length}` });
        },
      },
      uploadFileTypes: () => ["docx", "xlsx", "pdf"],
    });

    const cache = new ByteLruCache({ maxBytes: 48 * 1024 * 1024 });
    const actions = new SpaceActions({
      files: sf,
      emit: () => undefined,
      tempDir: () => dir,
      downloadsDir: () => dir,
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
      cache,
    });

    // Read DOCX twice -> 1 HTTP download (cached in RAM), parsed via internal.parseDocx with Uint8Array.
    const doc1 = await actions.readDocx("docs/int.docx");
    const doc2 = await actions.readDocx("docs/int.docx");
    expect(doc1.blueprint.meta.title).toBe("Интеграционный документ");
    expect(doc2.sha256).toBe(doc1.sha256);
    expect(httpHits).toBe(1);

    // Update DOCX -> compiles via internal.compileDocx, invalidates cache -> next read fetches new version over HTTP.
    const updatedBp = { ...doc1.blueprint, meta: { ...doc1.blueprint.meta, title: "Обновлённый документ" } };
    await actions.writeDocx("docs/int.docx", updatedBp);
    const doc3 = await actions.readDocx("docs/int.docx");
    expect(doc3.blueprint.meta.title).toBe("Обновлённый документ");
    expect(httpHits).toBe(2);

    // Parse XLSX & PDF via ExecutorHost with Uint8Array.
    const table = await actions.readTable("docs/int.xlsx");
    expect(table.sheets[0]?.columns).toEqual(["Отдел", "Бюджет"]);
    const blocks = await actions.readBlocks("docs/int.pdf");
    expect(blocks.blocks[0]?.text).toContain("Integration PDF Page");

    // Zero base64 arguments and zero temp files written to disk.
    for (const r of runs) {
      expect((r.args as { base64?: unknown }).base64).toBeUndefined();
    }
    expect(await readdir(dir)).toEqual([]);
  });
});
