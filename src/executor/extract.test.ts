import { describe, expect, it } from "vitest";
import { extractPdfPages, extractText } from "./extract.js";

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
});
