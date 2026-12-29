import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { minimalDocx } from "../../test/fixtures/docs.js";
import {
  clearExtractCache,
  extractPdfPages,
  extractText,
  extractTextCached,
  getExtractParseCount,
  resetExtractParseCount,
} from "./extract.js";
import { runTool } from "./run.js";

/** Builds a minimal valid multi-page PDF 1.4 buffer in memory (zero external dependencies). */
function buildMultiPagePdf(pages: readonly string[]): Buffer {
  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Helvetica Font
  const pageObjIds: number[] = [];
  const nextIdStart = 4;
  for (let i = 0; i < pages.length; i += 1) {
    pageObjIds.push(nextIdStart + i * 2);
  }
  objects.push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>\nendobj\n`);
  objects.push("3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n");

  for (let i = 0; i < pages.length; i += 1) {
    const pageId = nextIdStart + i * 2;
    const contentId = pageId + 1;
    const escaped = pages[i]!.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
    const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET\n`;
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );
    objects.push(`${contentId} 0 obj\n<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}endstream\nendobj\n`);
  }

  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += obj;
  }
  const xrefOffset = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

describe("executor/extract", () => {
  it("extractPdfPages извлекает PDF постранично (mergePages: false) без склейки страниц", async () => {
    const pdf = buildMultiPagePdf(["Page One Alpha", "Page Two Beta", "Page Three Gamma"]);
    const res = await extractPdfPages(pdf);
    expect(res.totalPages).toBe(3);
    expect(res.pages).toHaveLength(3);
    expect(res.pages[0]?.page).toBe(1);
    expect(res.pages[0]?.text).toContain("Page One Alpha");
    expect(res.pages[1]?.page).toBe(2);
    expect(res.pages[1]?.text).toContain("Page Two Beta");
    expect(res.pages[2]?.page).toBe(3);
    expect(res.pages[2]?.text).toContain("Page Three Gamma");
  });

  it("extractText для PDF продолжает возвращать объединённый текст всех страниц", async () => {
    const pdf = buildMultiPagePdf(["First page text", "Second page text"]);
    const res = await extractText("reglament.pdf", pdf);
    expect(res.mediaType).toBe("application/pdf");
    expect(res.text).toContain("First page text");
    expect(res.text).toContain("Second page text");
  });

  it("extractText корректно читает текстовый файл", async () => {
    const res = await extractText("notes.txt", Buffer.from("Привет, мир!", "utf8"));
    expect(res).toEqual({ text: "Привет, мир!", mediaType: "text/plain" });
  });

  it("extractTextCached кэширует результат по (path, mtimeMs, size) с 2 записями и инвалидируется при изменении mtimeMs", async () => {
    clearExtractCache();
    resetExtractParseCount();

    const buf = await minimalDocx("Большой документ " + "x".repeat(600_000));
    const meta1 = { mtimeMs: 1000, size: buf.byteLength };
    const r1 = await extractTextCached("/tmp/big.docx", meta1, buf, 10_000);
    const r2 = await extractTextCached("/tmp/big.docx", meta1, buf, 20_000);
    expect(r1.text).toBe(r2.text);
    expect(getExtractParseCount()).toBe(1);

    // Changing mtimeMs forces a fresh parse.
    await extractTextCached("/tmp/big.docx", { mtimeMs: 2000, size: buf.byteLength }, buf, 25_000);
    expect(getExtractParseCount()).toBe(2);
  });

  it("internal.extractDocumentText извлекает крупный документ (> 500 КБ текста) ровно за 1 вызов парсера", async () => {
    clearExtractCache();
    resetExtractParseCount();
    const dir = await mkdtemp(join(tmpdir(), "mb-extract-single-"));
    try {
      const largeBody = "Секция отчёта. ".repeat(45_000); // > 600K chars (> 2x 256 KiB fs.read chunks)
      const docxBytes = await minimalDocx(largeBody);
      await writeFile(join(dir, "large.docx"), docxBytes);

      const res = await runTool({
        kind: "run",
        id: "ext-1",
        tool: "internal.extractDocumentText",
        args: { root: "r1", path: "large.docx", maxChars: 2_000_000 },
        roots: [{ id: "r1", path: dir }],
        timeoutMs: 30_000,
      });
      expect(res.kind).toBe("result");
      if (res.kind !== "result" || !res.ok) throw new Error("expected ok result");
      const out = res.result as { text: string; total: number; truncated: boolean };
      expect(out.text.length).toBeGreaterThan(500_000);
      expect(out.truncated).toBe(false);
      expect(getExtractParseCount()).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
