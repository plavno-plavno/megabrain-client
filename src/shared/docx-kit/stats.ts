import type { DocBlueprint, DocListItem, DocRun } from "./schema";

function runsText(runs: readonly DocRun[]): string {
  return runs.map((r) => r.text).join("");
}

function listItemsText(items: readonly DocListItem[]): string[] {
  const out: string[] = [];
  for (const item of items) {
    const t = runsText(item.runs).trim();
    if (t) out.push(t);
    if (item.children?.length) out.push(...listItemsText(item.children));
  }
  return out;
}

/** Extracts plain text across all blocks of a `DocBlueprint`. */
export function extractPlainText(blueprint: DocBlueprint): string {
  const lines: string[] = [];
  if (blueprint.meta.title?.trim()) lines.push(blueprint.meta.title.trim());
  if (blueprint.meta.subtitle?.trim()) lines.push(blueprint.meta.subtitle.trim());
  for (const block of blueprint.blocks) {
    switch (block.type) {
      case "heading":
      case "paragraph":
      case "blockquote": {
        const t = runsText(block.runs).trim();
        if (t) lines.push(t);
        break;
      }
      case "bulletList":
      case "orderedList":
        lines.push(...listItemsText(block.items));
        break;
      case "taskList":
        for (const item of block.items) {
          const t = runsText(item.runs).trim();
          if (t) lines.push(`${item.checked ? "[x]" : "[ ]"} ${t}`);
        }
        break;
      case "table":
        for (const row of block.rows) {
          const cells = row.cells.map((c) => runsText(c.runs).trim());
          const line = cells.filter(Boolean).join("\t");
          if (line) lines.push(line);
        }
        break;
      case "callout": {
        const parts: string[] = [];
        if (block.title?.trim()) parts.push(block.title.trim());
        const body = runsText(block.runs).trim();
        if (body) parts.push(body);
        if (parts.length > 0) lines.push(parts.join(": "));
        break;
      }
      case "codeBlock":
        if (block.code.trim()) lines.push(block.code);
        break;
      case "toc":
        if (block.title?.trim()) lines.push(block.title.trim());
        break;
      case "image":
        if (block.caption?.trim()) lines.push(block.caption.trim());
        else if (block.alt?.trim()) lines.push(block.alt.trim());
        break;
      case "pageBreak":
      case "horizontalRule":
        break;
    }
  }
  return lines.join("\n");
}

/** Counts words (Unicode letters and digits) in plain text. */
export function countWords(text: string): number {
  const matches = text.match(/[\p{L}\p{N}]+/gu);
  return matches ? matches.length : 0;
}

/** Counts heading blocks (sections) in a `DocBlueprint`. */
export function countSections(blueprint: DocBlueprint): number {
  let n = 0;
  for (const b of blueprint.blocks) {
    if (b.type === "heading") n += 1;
  }
  return n;
}

/** Estimates page count based on explicit page breaks, margins, orientation, and word count. */
export function estimatePageCount(blueprint: DocBlueprint, wordCount?: number): number {
  const words = wordCount ?? countWords(extractPlainText(blueprint));
  let breaks = 0;
  for (const b of blueprint.blocks) {
    if (b.type === "pageBreak") breaks += 1;
  }
  const baseByMargins = blueprint.page.margins === "narrow" ? 460 : blueprint.page.margins === "wide" ? 300 : 380;
  const wordsPerPage = blueprint.page.orientation === "landscape" ? Math.round(baseByMargins * 1.15) : baseByMargins;
  const fromWords = Math.max(1, Math.ceil(words / wordsPerPage));
  return Math.max(1, breaks + 1, fromWords + breaks);
}
