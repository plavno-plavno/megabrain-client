import { Editor, generateHTML } from "@tiptap/react";
import { describe, expect, it } from "vitest";
import { DocBlueprint } from "../../src/shared/docx";
import {
  blueprintToTiptap,
  canonicalBlueprintJson,
  createDocxEditorExtensions,
  extractOutlineHeadings,
  SEARCH_HIGHLIGHT_PLUGIN_KEY,
  tiptapToBlueprint,
} from "./docx-blueprint-tiptap";

const TINY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function sampleBlueprint(): DocBlueprint {
  return DocBlueprint.parse({
    version: 1,
    meta: { title: "Спецификация", author: "Анна" },
    page: { size: "A4", orientation: "portrait", margins: "normal" },
    headerFooter: { headerText: "Верхний колонтитул", footerText: "{page} / {pages}", showPageNumbers: true },
    theme: "corporate",
    blocks: [
      { id: "b_1", type: "heading", level: 1, align: "center", runs: [{ text: "Заголовок 1" }] },
      { id: "b_2", type: "toc", title: "Оглавление", maxLevel: 3 },
      { id: "b_3", type: "heading", level: 2, runs: [{ text: "Раздел 2" }] },
      {
        id: "b_4",
        type: "paragraph",
        align: "justify",
        runs: [
          { text: "Текст " },
          { text: "жирный", bold: true },
          { text: " курсив", italic: true },
          { text: " подчёркнутый", underline: true },
          { text: " зачёркнутый", strike: true },
          { text: " код", code: true },
          { text: " подсветка", highlight: true },
          { text: " ссылка", link: "https://example.com/spec" },
        ],
      },
      {
        id: "b_5",
        type: "bulletList",
        items: [{ runs: [{ text: "Элемент A" }], children: [{ runs: [{ text: "Вложенный A1" }] }] }],
      },
      { id: "b_6", type: "orderedList", items: [{ runs: [{ text: "Первый" }] }, { runs: [{ text: "Второй" }] }] },
      {
        id: "b_7",
        type: "taskList",
        items: [
          { checked: true, runs: [{ text: "Готово" }] },
          { checked: false, runs: [{ text: "В работе" }] },
        ],
      },
      {
        id: "b_8",
        type: "table",
        headerRow: true,
        columns: [{ widthPct: 50 }, { widthPct: 50 }],
        rows: [
          { cells: [{ runs: [{ text: "Поле" }], align: "left" }, { runs: [{ text: "Значение" }], align: "right" }] },
          { cells: [{ runs: [{ text: "Статус" }] }, { runs: [{ text: "OK" }], align: "center" }] },
        ],
      },
      { id: "b_9", type: "callout", tone: "warning", title: "Внимание", runs: [{ text: "Проверьте поля." }] },
      { id: "b_10", type: "blockquote", runs: [{ text: "Цитата документа." }] },
      { id: "b_11", type: "codeBlock", language: "ts", code: "const ok = true;" },
      { id: "b_12", type: "image", dataUri: TINY_PNG, alt: "Схема", caption: "Рис. 1", widthPct: 50, align: "center" },
      { id: "b_13", type: "horizontalRule" },
      { id: "b_14", type: "pageBreak" },
      { id: "b_15", type: "heading", level: 3, runs: [{ text: "Подраздел 3" }] },
    ],
  });
}

describe("docx-blueprint-tiptap: конвертация 12+ блоков, ноль inline style= и подсветка поиска (3.1)", () => {
  it("обратимо конвертирует все блоки DocBlueprint v1 <-> TipTap JSON без потери id и структуры", () => {
    const bp = sampleBlueprint();
    const tiptapDoc = blueprintToTiptap(bp);
    const roundTripped = tiptapToBlueprint(tiptapDoc, bp);
    expect(roundTripped).toEqual(bp);
    expect(canonicalBlueprintJson(roundTripped)).toBe(canonicalBlueprintJson(bp));

    const outline = extractOutlineHeadings(tiptapDoc);
    expect(outline.map((h) => [h.level, h.text])).toEqual([
      [1, "Заголовок 1"],
      [2, "Раздел 2"],
      [3, "Подраздел 3"],
    ]);
  });

  it("генерирует HTML со статическими CSS-классами и нулём inline style= атрибутов", () => {
    const bp = sampleBlueprint();
    const extensions = createDocxEditorExtensions({ pageBreakLabel: "Разрыв страницы", tocDefaultTitle: "Оглавление" });
    const html = generateHTML(blueprintToTiptap(bp), extensions);
    expect(html).not.toMatch(/\bstyle\s*=/i);
    expect(html).toContain("docx-align-center");
    expect(html).toContain("docx-align-justify");
    expect(html).toContain("docx-highlight");
    expect(html).toContain("docx-table");
    expect(html).toContain("docx-callout-warning");
    expect(html).toContain("docx-toc");
    expect(html).toContain("docx-page-break");
    expect(html).toContain("docx-img-w-50");
  });

  it("SearchHighlightExtension создаёт декорации поиска без изменения документа и без inline style", () => {
    const bp = sampleBlueprint();
    const el = document.createElement("div");
    document.body.appendChild(el);
    const editor = new Editor({
      element: el,
      injectCSS: false,
      extensions: createDocxEditorExtensions({ initialHighlightQuery: "Цитата" }),
      content: blueprintToTiptap(bp),
    });

    const matches = el.querySelectorAll('[data-search-match="true"]');
    expect(matches.length).toBeGreaterThanOrEqual(1);
    expect(matches[0]?.textContent).toBe("Цитата");
    expect(Array.from(el.querySelectorAll("[style]")).map((n) => `${n.tagName}:${n.getAttribute("style")}`)).toEqual([]);
    expect(tiptapToBlueprint(editor.getJSON(), bp)).toEqual(bp);

    // Updating search query via plugin meta refreshes decorations without changing doc
    editor.view.dispatch(editor.state.tr.setMeta(SEARCH_HIGHLIGHT_PLUGIN_KEY, "Раздел"));
    const updatedMatches = el.querySelectorAll('[data-search-match="true"]');
    expect(updatedMatches.length).toBeGreaterThanOrEqual(1);
    expect(updatedMatches[0]?.textContent).toBe("Раздел");

    editor.destroy();
    el.remove();
  });
});
