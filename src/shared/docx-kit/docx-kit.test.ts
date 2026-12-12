import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  BLUEPRINT_ZIP_ENTRY,
  compileDocx,
  createBlueprintFromTemplate,
  DocBlueprint,
  DocxKitError,
  DOCX_MAX_BYTES,
  EmbeddedBlueprintPayload,
  isSafeDocLink,
  isSafeDocxRasterDataUri,
  parseDocx,
} from "./index.js";

// Valid 1x1 transparent PNG
const TINY_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TINY_PNG_URI = `data:image/png;base64,${TINY_PNG_BASE64}`;

function fullFixtureBlueprint(): DocBlueprint {
  return DocBlueprint.parse({
    version: 1,
    meta: { title: "Квартальный отчёт Q4", subtitle: "Финансовые итоги", author: "Мария", date: "2026-12-12" },
    page: { size: "Letter", orientation: "landscape", margins: "narrow" },
    headerFooter: {
      headerText: "Конфиденциально — Q4",
      footerText: "Страница {page} из {pages}",
      showPageNumbers: true,
      differentFirstPage: true,
    },
    theme: "legal",
    blocks: [
      { id: "b_1", type: "heading", level: 1, align: "center", runs: [{ text: "Итоги Q4", bold: true }] },
      { id: "b_2", type: "toc", title: "Оглавление", maxLevel: 3 },
      { id: "b_3", type: "heading", level: 2, runs: [{ text: "Ключевые факты" }] },
      {
        id: "b_4",
        type: "paragraph",
        align: "justify",
        runs: [
          { text: "Обычный " },
          { text: "жирный", bold: true },
          { text: " курсив", italic: true },
          { text: " подчёркнутый", underline: true },
          { text: " зачёркнутый", strike: true },
          { text: " код", code: true },
          { text: " маркер", highlight: true },
          { text: " ссылка", link: "https://example.com/report" },
          { text: " почта", link: "mailto:team@example.com" },
        ],
      },
      {
        id: "b_5",
        type: "bulletList",
        items: [
          {
            runs: [{ text: "Пункт 1" }],
            children: [{ runs: [{ text: "Подпункт 1.1", italic: true }] }],
          },
          { runs: [{ text: "Пункт 2" }] },
        ],
      },
      {
        id: "b_6",
        type: "orderedList",
        items: [{ runs: [{ text: "Шаг первый" }] }, { runs: [{ text: "Шаг второй" }] }],
      },
      {
        id: "b_7",
        type: "taskList",
        items: [
          { checked: true, runs: [{ text: "Проверить бюджет" }] },
          { checked: false, runs: [{ text: "Отправить клиенту" }] },
        ],
      },
      {
        id: "b_8",
        type: "table",
        headerRow: true,
        columns: [{ widthPct: 50 }, { widthPct: 50 }],
        rows: [
          {
            cells: [
              { runs: [{ text: "Метрика", bold: true }], align: "left", shading: "E5E7EB" },
              { runs: [{ text: "Значение", bold: true }], align: "right" },
            ],
          },
          {
            cells: [
              { runs: [{ text: "Выручка" }] },
              { runs: [{ text: "120 млн ₽" }], align: "right" },
            ],
          },
        ],
      },
      {
        id: "b_9",
        type: "callout",
        tone: "warning",
        title: "Важное замечание",
        runs: [{ text: "Данные предварительные." }],
      },
      { id: "b_10", type: "blockquote", runs: [{ text: "Точность важнее скорости." }] },
      { id: "b_11", type: "codeBlock", language: "sql", code: "SELECT sum(amount) FROM invoices;" },
      { id: "b_12", type: "image", dataUri: TINY_PNG_URI, alt: "График", caption: "Рис. 1", widthPct: 50, align: "center" },
      { id: "b_13", type: "horizontalRule" },
      { id: "b_14", type: "pageBreak" },
      { id: "b_15", type: "heading", level: 3, runs: [{ text: "Приложение" }] },
    ],
  });
}

describe("docx-kit: каноническая модель, компиляция, разбор и безопасность (1.1)", () => {
  it("docx-editor-ui: Открытие и сохранение документа с встроенным blueprint без потерь", async () => {
    const bp = fullFixtureBlueprint();
    const compiled = await compileDocx(bp);
    expect(compiled.bytes.byteLength).toBeGreaterThan(500);
    expect(compiled.bytes.byteLength).toBeLessThan(DOCX_MAX_BYTES);
    expect(compiled.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(compiled.wordCount).toBeGreaterThan(15);
    expect(compiled.sectionsCount).toBe(3);
    expect(compiled.estimatedPages).toBeGreaterThanOrEqual(2);

    // Embedded `megabrain/blueprint.json` matches exact canonical envelope.
    const zip = await JSZip.loadAsync(compiled.bytes);
    const rawEmbedded = await zip.file(BLUEPRINT_ZIP_ENTRY)!.async("string");
    const envelope = EmbeddedBlueprintPayload.parse(JSON.parse(rawEmbedded));
    expect(envelope.version).toBe(1);
    expect(envelope.documentXmlSha256).toBe(compiled.documentXmlSha256);
    expect(envelope.blueprint).toEqual(bp);

    // Lossless round-trip returns exact blueprint and empty warnings.
    const parsed = await parseDocx(compiled.bytes);
    expect(parsed.fidelity).toBe("lossless");
    expect(parsed.warnings).toEqual([]);
    expect(parsed.blueprint).toEqual(bp);
    expect(parsed.wordCount).toBe(compiled.wordCount);
    expect(parsed.sectionsCount).toBe(compiled.sectionsCount);
  });

  it("внешняя правка word/document.xml переводит разбор в fidelity=imported вместо тихой потери правок", async () => {
    const bp = createBlueprintFromTemplate("memo", "Записка");
    const compiled = await compileDocx(bp);
    const zip = await JSZip.loadAsync(compiled.bytes);
    const docXml = await zip.file("word/document.xml")!.async("string");
    zip.file("word/document.xml", docXml.replace("Записка", "Правка из MS Word"));
    const modified = await zip.generateAsync({ type: "uint8array" });

    const parsed = await parseDocx(modified);
    expect(parsed.fidelity).toBe("imported");
    expect(parsed.plainText).toContain("Правка из MS Word");
  });

  it("импорт внешнего .docx без blueprint возвращает fidelity=imported и все типизированные warnings", async () => {
    const zip = new JSZip();
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
                  xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"
                  xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
        <w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Внешний документ</w:t></w:r></w:p>
          <w:p>
            <w:commentRangeStart w:id="0"/>
            <w:ins w:id="1" w:author="Word"><w:r><w:t>Добавленный текст</w:t></w:r></w:ins>
            <w:r><w:drawing><wp:anchor/><dgm:relIds/></w:drawing></w:r>
            <m:oMath/>
          </w:p>
          <w:tbl>
            <w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:p><w:r><w:t>Колонка</w:t></w:r></w:p></w:tc></w:tr>
            <w:tr><w:tc><w:p><w:r><w:t>Значение</w:t></w:r></w:p></w:tc></w:tr>
          </w:tbl>
        </w:body>
      </w:document>`,
    );
    zip.file("word/comments.xml", `<?xml version="1.0"?><w:comments/>`);
    zip.file("word/vbaProject.bin", new Uint8Array([1, 2, 3, 4]));
    zip.file("word/diagrams/data1.xml", `<dgm:dataModel/>`);

    const bytes = await zip.generateAsync({ type: "uint8array" });
    const parsed = await parseDocx(bytes);
    expect(parsed.fidelity).toBe("imported");
    expect(new Set(parsed.warnings)).toEqual(
      new Set(["smartart", "floating_shapes", "macros", "track_changes", "comments", "unsupported_elements"]),
    );
    expect(parsed.blueprint.blocks.some((b) => b.type === "heading")).toBe(true);
    expect(parsed.blueprint.blocks.some((b) => b.type === "table" && b.headerRow === true)).toBe(true);
  });

  it("docx-editor-ui: Изоляция сырых байт DOCX и защита от ZIP-бомб и превышения лимита 10 МБ", async () => {
    // > 10 MiB rejected
    const oversized = new Uint8Array(DOCX_MAX_BYTES + 1);
    oversized.set([0x50, 0x4b, 0x03, 0x04]);
    await expect(parseDocx(oversized)).rejects.toMatchObject({ code: "DOC_TOO_LARGE" });

    // Non-ZIP rejected
    await expect(parseDocx(new Uint8Array([1, 2, 3, 4, 5]))).rejects.toMatchObject({ code: "invalid_docx" });

    // ZIP without word/document.xml rejected
    const noDocZip = new JSZip();
    noDocZip.file("hello.txt", "world");
    await expect(parseDocx(await noDocZip.generateAsync({ type: "uint8array" }))).rejects.toMatchObject({ code: "invalid_docx" });

    // Path traversal inside ZIP rejected
    const traversalZip = new JSZip();
    traversalZip.file("word/document.xml", "<w:document><w:body/></w:document>");
    traversalZip.file("../escape.xml", "pwn");
    await expect(parseDocx(await traversalZip.generateAsync({ type: "uint8array" }))).rejects.toMatchObject({ code: "ZIP_GUARD_EXCEEDED" });

    // > 500 entries rejected
    const manyZip = new JSZip();
    manyZip.file("word/document.xml", "<w:document><w:body/></w:document>");
    for (let i = 0; i < 501; i++) manyZip.file(`word/extra_${i}.txt`, "x");
    await expect(parseDocx(await manyZip.generateAsync({ type: "uint8array" }))).rejects.toMatchObject({ code: "ZIP_GUARD_EXCEEDED" });

    // High compression ratio ZIP bomb (>100:1 on >64 KiB entry) rejected
    const bombZip = new JSZip();
    bombZip.file("word/document.xml", `<w:document><w:body><w:p><w:r><w:t>${"A".repeat(250_000)}</w:t></w:r></w:p></w:body></w:document>`);
    const bombBytes = await bombZip.generateAsync({ type: "uint8array", compression: "DEFLATE", compressionOptions: { level: 9 } });
    expect(bombBytes.byteLength).toBeLessThan(2_500);
    await expect(parseDocx(bombBytes)).rejects.toBeInstanceOf(DocxKitError);
    await expect(parseDocx(bombBytes)).rejects.toMatchObject({ code: "ZIP_GUARD_EXCEEDED" });
  });

  it("docx-editor-ui: Санитизация ссылок и растровых изображений при разборе документа", async () => {
    expect(isSafeDocLink("https://megabrain.example/doc")).toBe(true);
    expect(isSafeDocLink("http://example.com")).toBe(true);
    expect(isSafeDocLink("mailto:user@example.com")).toBe(true);
    expect(isSafeDocLink("javascript:alert(1)")).toBe(false);
    expect(isSafeDocLink("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeDocLink("file:///etc/passwd")).toBe(false);
    expect(isSafeDocLink("vbscript:msgbox(1)")).toBe(false);

    expect(isSafeDocxRasterDataUri(TINY_PNG_URI)).toBe(true);
    expect(isSafeDocxRasterDataUri("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toBe(false);

    // Schema rejects javascript: link and SVG image
    expect(
      DocBlueprint.safeParse({
        version: 1,
        blocks: [{ id: "b_1", type: "paragraph", runs: [{ text: "click", link: "javascript:alert(1)" }] }],
      }).success,
    ).toBe(false);
    expect(
      DocBlueprint.safeParse({
        version: 1,
        blocks: [{ id: "b_1", type: "image", dataUri: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" }],
      }).success,
    ).toBe(false);

    // External DOCX containing javascript:/file: links and disguised SVG media strips them with warning
    const zip = new JSZip();
    zip.file(
      "word/_rels/document.xml.rels",
      `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rIdBad1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
        <Relationship Id="rIdBad2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="file:///etc/passwd" TargetMode="External"/>
        <Relationship Id="rIdOk" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/ok" TargetMode="External"/>
        <Relationship Id="rIdSvg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/evil.svg"/>
        <Relationship Id="rIdPng" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/ok.png"/>
      </Relationships>`,
    );
    zip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
                  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <w:body>
          <w:p>
            <w:hyperlink r:id="rIdBad1"><w:r><w:t>bad1</w:t></w:r></w:hyperlink>
            <w:hyperlink r:id="rIdBad2"><w:r><w:t>bad2</w:t></w:r></w:hyperlink>
            <w:hyperlink r:id="rIdOk"><w:r><w:t>good</w:t></w:r></w:hyperlink>
          </w:p>
          <w:p>
            <w:r><w:drawing><a:blip r:embed="rIdSvg"/></w:drawing></w:r>
            <w:r><w:drawing><a:blip r:embed="rIdPng"/></w:drawing></w:r>
          </w:p>
        </w:body>
      </w:document>`,
    );
    zip.file("word/media/evil.svg", `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`);
    zip.file("word/media/ok.png", Buffer.from(TINY_PNG_BASE64, "base64"));

    const parsed = await parseDocx(await zip.generateAsync({ type: "uint8array" }));
    expect(parsed.warnings).toContain("unsupported_elements");
    const para = parsed.blueprint.blocks.find((b) => b.type === "paragraph");
    expect(para && para.type === "paragraph").toBe(true);
    if (para && para.type === "paragraph") {
      expect(para.runs.find((r) => r.text === "bad1")?.link).toBeUndefined();
      expect(para.runs.find((r) => r.text === "bad2")?.link).toBeUndefined();
      expect(para.runs.find((r) => r.text === "good")?.link).toBe("https://example.com/ok");
    }
    const images = parsed.blueprint.blocks.filter((b) => b.type === "image");
    expect(images).toHaveLength(1);
    expect(images[0]!.type === "image" && images[0]!.dataUri.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("шаблоны документов валидны, а package.json не содержит коммерческих @tiptap-pro/*", () => {
    for (const tpl of ["blank", "memo", "report", "meeting_notes"] as const) {
      const bp = createBlueprintFromTemplate(tpl, "Тестовый документ");
      expect(() => DocBlueprint.parse(bp)).not.toThrow();
    }
    const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
    expect(allDeps.filter((d) => d.startsWith("@tiptap-pro/"))).toEqual([]);
  });
});
