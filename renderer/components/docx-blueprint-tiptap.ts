import { Extension, mergeAttributes, Node, type Extensions, type JSONContent } from "@tiptap/react";
import CharacterCount from "@tiptap/extension-character-count";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import Link from "@tiptap/extension-link";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import TextAlign from "@tiptap/extension-text-align";
import Underline from "@tiptap/extension-underline";
import StarterKit from "@tiptap/starter-kit";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  DocBlueprint,
  isSafeDocLink,
  isSafeDocxRasterDataUri,
  type DocAlign,
  type DocBlock,
  type DocCalloutTone,
  type DocRun,
} from "../../src/shared/docx";
import type { DocListItem, DocTableCell, DocTableRow } from "../../src/shared/docx-kit/schema";

const ALIGN_CLASSES: Readonly<Record<DocAlign, string>> = {
  left: "docx-align-left",
  center: "docx-align-center",
  right: "docx-align-right",
  justify: "docx-align-justify",
};

const BLOCK_NODE_TYPES = [
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "taskList",
  "table",
  "callout",
  "blockquote",
  "codeBlock",
  "toc",
  "image",
  "pageBreak",
  "horizontalRule",
] as const;

export function snapImageWidthPct(pct: number | undefined): 25 | 50 | 75 | 100 {
  if (!pct || !Number.isFinite(pct)) return 100;
  if (pct <= 37) return 25;
  if (pct <= 62) return 50;
  if (pct <= 87) return 75;
  return 100;
}

/** Preserves canonical `DocBlock.id` across TipTap edits without inline styles. */
export const BlockIdExtension = Extension.create({
  name: "blockId",
  addGlobalAttributes() {
    return [
      {
        types: [...BLOCK_NODE_TYPES],
        attributes: {
          blockId: {
            default: null,
            parseHTML: (el) => el.getAttribute("data-block-id"),
            renderHTML: (attrs) => (attrs.blockId ? { "data-block-id": String(attrs.blockId) } : {}),
          },
        },
      },
    ];
  },
});

/** CSP-safe TextAlign: uses static CSS classes instead of inline `style="text-align: ..."`. */
export const CspTextAlign = TextAlign.extend({
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          textAlign: {
            default: this.options.defaultAlignment,
            parseHTML: (el) => {
              const attr = el.getAttribute("data-text-align");
              if (attr === "left" || attr === "center" || attr === "right" || attr === "justify") return attr;
              for (const [k, cls] of Object.entries(ALIGN_CLASSES)) {
                if (el.classList.contains(cls)) return k;
              }
              return this.options.defaultAlignment;
            },
            renderHTML: (attrs) => {
              const a = attrs.textAlign as DocAlign | null | undefined;
              if (!a || a === this.options.defaultAlignment || !(a in ALIGN_CLASSES)) return {};
              return { "data-text-align": a, class: ALIGN_CLASSES[a] };
            },
          },
        },
      },
    ];
  },
});

/** CSP-safe Highlight: renders `<mark class="docx-highlight">` with zero inline styles. */
export const CspHighlight = Highlight.extend({
  addAttributes() {
    return {};
  },
  renderHTML({ HTMLAttributes }) {
    return ["mark", mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0];
  },
});

/** CSP-safe Table: disables `TableView` and `<colgroup><col style=...>` / `<table style=...>`. */
export const CspTable = Table.extend({
  renderHTML({ HTMLAttributes }) {
    const rest = { ...HTMLAttributes };
    delete rest.style;
    return ["table", mergeAttributes(this.options.HTMLAttributes, rest, { class: "docx-table" }), ["tbody", 0]];
  },
  addNodeView() {
    return null;
  },
});

function cspCellAttributes() {
  return {
    colspan: {
      default: 1,
      parseHTML: (el: HTMLElement) => Number(el.getAttribute("colspan")) || 1,
      renderHTML: (attrs: Record<string, unknown>) => (attrs.colspan && Number(attrs.colspan) > 1 ? { colspan: Number(attrs.colspan) } : {}),
    },
    rowspan: {
      default: 1,
      parseHTML: (el: HTMLElement) => Number(el.getAttribute("rowspan")) || 1,
      renderHTML: (attrs: Record<string, unknown>) => (attrs.rowspan && Number(attrs.rowspan) > 1 ? { rowspan: Number(attrs.rowspan) } : {}),
    },
    align: {
      default: null,
      parseHTML: (el: HTMLElement) => {
        const v = el.getAttribute("data-align");
        return v === "left" || v === "center" || v === "right" || v === "justify" ? v : null;
      },
      renderHTML: (attrs: Record<string, unknown>) => {
        const a = attrs.align as DocAlign | null | undefined;
        return a && a in ALIGN_CLASSES ? { "data-align": a, class: ALIGN_CLASSES[a] } : {};
      },
    },
    shading: {
      default: null,
      parseHTML: (el: HTMLElement) => el.getAttribute("data-shading"),
      renderHTML: (attrs: Record<string, unknown>) => (attrs.shading ? { "data-shading": String(attrs.shading) } : {}),
    },
  };
}

export const CspTableCell = TableCell.extend({
  addAttributes() {
    return cspCellAttributes();
  },
  renderHTML({ HTMLAttributes }) {
    const rest = { ...HTMLAttributes };
    delete rest.style;
    return ["td", mergeAttributes(this.options.HTMLAttributes, rest), 0];
  },
});

export const CspTableHeader = TableHeader.extend({
  addAttributes() {
    return cspCellAttributes();
  },
  renderHTML({ HTMLAttributes }) {
    const rest = { ...HTMLAttributes };
    delete rest.style;
    return ["th", mergeAttributes(this.options.HTMLAttributes, rest), 0];
  },
});

/** CSP-safe TaskItem: avoids inline `style` on screen-reader label in TipTap v3's default NodeView. */
export const CspTaskItem = TaskItem.extend({
  addNodeView() {
    return ({ node, HTMLAttributes, getPos, editor }) => {
      let currentNode = node;
      const listItem = document.createElement("li");
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      const srSpan = document.createElement("span");
      const content = document.createElement("div");

      listItem.className = "docx-task-item";
      listItem.dataset.type = "taskItem";
      listItem.dataset.checked = String(Boolean(node.attrs.checked));
      for (const [k, v] of Object.entries(HTMLAttributes)) {
        if (k !== "style" && v !== undefined && v !== null) {
          listItem.setAttribute(k, String(v));
        }
      }

      label.contentEditable = "false";
      checkbox.type = "checkbox";
      checkbox.checked = Boolean(node.attrs.checked);
      checkbox.disabled = !editor.isEditable;
      srSpan.className = "sr-only";
      srSpan.textContent = "Task item";

      checkbox.addEventListener("change", () => {
        if (!editor.isEditable) {
          checkbox.checked = Boolean(currentNode.attrs.checked);
          return;
        }
        const checked = checkbox.checked;
        if (typeof getPos === "function") {
          const pos = getPos();
          if (typeof pos === "number") {
            editor
              .chain()
              .focus(undefined, { scrollIntoView: false })
              .command(({ tr }) => {
                tr.setNodeMarkup(pos, undefined, { ...currentNode.attrs, checked });
                return true;
              })
              .run();
          }
        }
      });

      label.append(checkbox, srSpan);
      listItem.append(label, content);

      return {
        dom: listItem,
        contentDOM: content,
        update: (updatedNode) => {
          if (updatedNode.type !== this.type) return false;
          currentNode = updatedNode;
          listItem.dataset.checked = String(Boolean(updatedNode.attrs.checked));
          checkbox.checked = Boolean(updatedNode.attrs.checked);
          checkbox.disabled = !editor.isEditable;
          return true;
        },
      };
    };
  },
});

/** CSP-safe raster Image: uses discrete CSS width & alignment classes, never inline `style`. */
export const CspImage = Image.extend({
  group: "block",
  inline: false,
  atom: true,
  addAttributes() {
    return {
      src: {
        default: null,
        parseHTML: (el) => {
          const img = el.tagName === "IMG" ? el : el.querySelector("img");
          const src = img?.getAttribute("src") ?? "";
          return isSafeDocxRasterDataUri(src) ? src : null;
        },
      },
      alt: {
        default: null,
        parseHTML: (el) => {
          const img = el.tagName === "IMG" ? el : el.querySelector("img");
          return img?.getAttribute("alt") ?? null;
        },
      },
      caption: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-caption"),
      },
      widthPct: {
        default: 100,
        parseHTML: (el) => snapImageWidthPct(Number(el.getAttribute("data-width-pct")) || 100),
      },
      align: {
        default: "center",
        parseHTML: (el) => {
          const a = el.getAttribute("data-align");
          return a === "left" || a === "right" ? a : "center";
        },
      },
    };
  },
  parseHTML() {
    return [{ tag: "figure[data-docx-image]" }, { tag: "img[src]" }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const src = typeof node.attrs.src === "string" && isSafeDocxRasterDataUri(node.attrs.src) ? node.attrs.src : "";
    const alt = typeof node.attrs.alt === "string" ? node.attrs.alt : "";
    const caption = typeof node.attrs.caption === "string" ? node.attrs.caption : "";
    const widthPct = snapImageWidthPct(Number(node.attrs.widthPct));
    const align = node.attrs.align === "left" || node.attrs.align === "right" ? node.attrs.align : "center";
    const blockIdAttr = HTMLAttributes["data-block-id"] ? { "data-block-id": String(HTMLAttributes["data-block-id"]) } : {};

    const children: unknown[] = [
      [
        "img",
        {
          src,
          alt,
          class: `docx-image docx-img-w-${widthPct}`,
        },
      ],
    ];
    if (caption) {
      children.push(["figcaption", { class: "docx-image-caption" }, caption]);
    }
    return [
      "figure",
      {
        ...blockIdAttr,
        "data-docx-image": "true",
        "data-testid": "docx-image-block",
        "data-width-pct": String(widthPct),
        "data-align": align,
        ...(caption ? { "data-caption": caption } : {}),
        class: `docx-image-figure docx-img-align-${align}`,
      },
      ...children,
    ] as never;
  },
});

/** Custom MIT Callout block (`info` | `warning` | `success` | `note`) styled via static CSS classes. */
export const CalloutNode = Node.create({
  name: "callout",
  group: "block",
  content: "paragraph+",
  defining: true,
  addAttributes() {
    return {
      tone: {
        default: "info",
        parseHTML: (el) => {
          const t = el.getAttribute("data-tone");
          return t === "warning" || t === "success" || t === "note" ? t : "info";
        },
      },
      title: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-title"),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const tone: DocCalloutTone =
      node.attrs.tone === "warning" || node.attrs.tone === "success" || node.attrs.tone === "note" ? node.attrs.tone : "info";
    const title = typeof node.attrs.title === "string" ? node.attrs.title : "";
    const blockIdAttr = HTMLAttributes["data-block-id"] ? { "data-block-id": String(HTMLAttributes["data-block-id"]) } : {};
    return [
      "div",
      {
        ...blockIdAttr,
        "data-type": "callout",
        "data-testid": "docx-callout",
        "data-tone": tone,
        ...(title ? { "data-title": title } : {}),
        class: `docx-callout docx-callout-${tone}`,
      },
      0,
    ];
  },
});

/** Custom MIT Table of Contents block (`toc`). */
export const TocNode = Node.create<{ defaultTitle: string }>({
  name: "toc",
  group: "block",
  atom: true,
  addOptions() {
    return { defaultTitle: "Table of Contents" };
  },
  addAttributes() {
    return {
      title: {
        default: null,
        parseHTML: (el) => el.getAttribute("data-title"),
      },
      maxLevel: {
        default: 3,
        parseHTML: (el) => {
          const n = Number(el.getAttribute("data-max-level"));
          return n === 1 || n === 2 || n === 3 ? n : 3;
        },
      },
    };
  },
  parseHTML() {
    return [{ tag: 'nav[data-type="toc"]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const title = (typeof node.attrs.title === "string" && node.attrs.title.trim()) || this.options.defaultTitle;
    const maxLevel = node.attrs.maxLevel === 1 || node.attrs.maxLevel === 2 ? node.attrs.maxLevel : 3;
    const blockIdAttr = HTMLAttributes["data-block-id"] ? { "data-block-id": String(HTMLAttributes["data-block-id"]) } : {};
    return [
      "nav",
      {
        ...blockIdAttr,
        "data-type": "toc",
        "data-testid": "docx-toc-block",
        "data-title": title,
        "data-max-level": String(maxLevel),
        class: "docx-toc",
      },
      ["div", { class: "docx-toc-title" }, title],
    ];
  },
});

/** Custom MIT Page Break atom block (`pageBreak`). */
export const PageBreakNode = Node.create<{ label: string }>({
  name: "pageBreak",
  group: "block",
  atom: true,
  addOptions() {
    return { label: "Page break" };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="page-break"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    const blockIdAttr = HTMLAttributes["data-block-id"] ? { "data-block-id": String(HTMLAttributes["data-block-id"]) } : {};
    return [
      "div",
      {
        ...blockIdAttr,
        "data-type": "page-break",
        "data-testid": "docx-page-break",
        role: "separator",
        class: "docx-page-break",
      },
      ["span", { class: "docx-page-break-label" }, this.options.label],
    ];
  },
});

export const SEARCH_HIGHLIGHT_PLUGIN_KEY = new PluginKey<{ query: string; decorations: DecorationSet }>("docxSearchHighlight");

function buildSearchDecorations(doc: Parameters<typeof DecorationSet.create>[0], rawQuery: string): DecorationSet {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    const lower = node.text.toLowerCase();
    let idx = 0;
    while (idx < lower.length) {
      const hit = lower.indexOf(q, idx);
      if (hit === -1) break;
      decorations.push(
        Decoration.inline(pos + hit, pos + hit + q.length, {
          class: "docx-search-match",
          "data-search-match": "true",
        }),
      );
      idx = hit + Math.max(1, q.length);
    }
  });
  return DecorationSet.create(doc, decorations);
}

/** Lightweight ProseMirror DecorationSet plugin for highlighting global search matches without mutating the doc. */
export const SearchHighlightExtension = Extension.create<{ initialQuery: string }>({
  name: "docxSearchHighlight",
  addOptions() {
    return { initialQuery: "" };
  },
  addProseMirrorPlugins() {
    const initialQuery = this.options.initialQuery;
    return [
      new Plugin({
        key: SEARCH_HIGHLIGHT_PLUGIN_KEY,
        state: {
          init: (_config, state) => ({
            query: initialQuery,
            decorations: buildSearchDecorations(state.doc, initialQuery),
          }),
          apply: (tr, prev) => {
            const meta = tr.getMeta(SEARCH_HIGHLIGHT_PLUGIN_KEY) as string | undefined;
            const query = meta !== undefined ? meta : prev.query;
            if (meta === undefined && !tr.docChanged) return prev;
            return {
              query,
              decorations: buildSearchDecorations(tr.doc, query),
            };
          },
        },
        props: {
          decorations(state) {
            return SEARCH_HIGHLIGHT_PLUGIN_KEY.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

/** Builds the complete pure-MIT, zero-inline-style TipTap extension suite for `DocxEditorPane`. */
export function createDocxEditorExtensions(opts?: {
  pageBreakLabel?: string;
  tocDefaultTitle?: string;
  initialHighlightQuery?: string;
}): Extensions {
  return [
    StarterKit.configure({
      link: false,
      underline: false,
      dropcursor: false,
      heading: { levels: [1, 2, 3, 4] },
      paragraph: { HTMLAttributes: { dir: "auto" } },
      blockquote: { HTMLAttributes: { class: "docx-blockquote", dir: "auto" } },
      codeBlock: { HTMLAttributes: { class: "docx-code-block", dir: "ltr" } },
      horizontalRule: { HTMLAttributes: { class: "docx-hr" } },
    }),
    BlockIdExtension,
    Underline,
    Link.configure({
      openOnClick: false,
      autolink: false,
      linkOnPaste: false,
      HTMLAttributes: { class: "docx-link", rel: "noopener noreferrer nofollow" },
      isAllowedUri: (url) => isSafeDocLink(url),
    }),
    CspHighlight.configure({ multicolor: false, HTMLAttributes: { class: "docx-highlight" } }),
    CspTextAlign.configure({ types: ["heading", "paragraph"], defaultAlignment: "left" }),
    CspTable.configure({ resizable: false }),
    TableRow,
    CspTableCell,
    CspTableHeader,
    TaskList.configure({ HTMLAttributes: { class: "docx-task-list" } }),
    CspTaskItem.configure({ nested: false, HTMLAttributes: { class: "docx-task-item" } }),
    CspImage,
    CalloutNode,
    TocNode.configure({ defaultTitle: opts?.tocDefaultTitle ?? "Table of Contents" }),
    PageBreakNode.configure({ label: opts?.pageBreakLabel ?? "Page break" }),
    CharacterCount,
    SearchHighlightExtension.configure({ initialQuery: opts?.initialHighlightQuery ?? "" }),
  ];
}

// -----------------------------------------------------------------------------
// Bidirectional converter: DocBlueprint v1 <-> TipTap JSONContent
// -----------------------------------------------------------------------------

function runsToTiptapInline(runs: readonly DocRun[]): JSONContent[] {
  const out: JSONContent[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const marks: { type: string; attrs?: Record<string, unknown> }[] = [];
    if (run.bold) marks.push({ type: "bold" });
    if (run.italic) marks.push({ type: "italic" });
    if (run.underline) marks.push({ type: "underline" });
    if (run.strike) marks.push({ type: "strike" });
    if (run.code) marks.push({ type: "code" });
    if (run.highlight) marks.push({ type: "highlight" });
    if (run.link && isSafeDocLink(run.link)) marks.push({ type: "link", attrs: { href: run.link } });

    const parts = run.text.split("\n");
    parts.forEach((part, idx) => {
      if (idx > 0) out.push({ type: "hardBreak" });
      if (part) out.push({ type: "text", text: part, ...(marks.length > 0 ? { marks } : {}) });
    });
  }
  return out;
}

function listItemsToTiptap(items: readonly DocListItem[], listType: "bulletList" | "orderedList"): JSONContent[] {
  return items.map((item) => {
    const content: JSONContent[] = [{ type: "paragraph", ...(runsToTiptapInline(item.runs).length ? { content: runsToTiptapInline(item.runs) } : {}) }];
    if (item.children?.length) {
      content.push({ type: listType, content: listItemsToTiptap(item.children, listType) });
    }
    return { type: "listItem", content };
  });
}

/** Converts a canonical `DocBlueprint` v1 into a TipTap `doc` JSONContent tree. */
export function blueprintToTiptap(blueprint: DocBlueprint): JSONContent {
  const content: JSONContent[] = blueprint.blocks.map((block): JSONContent => {
    const idAttr = { blockId: block.id };
    switch (block.type) {
      case "heading": {
        const inline = runsToTiptapInline(block.runs);
        return {
          type: "heading",
          attrs: { ...idAttr, level: block.level, textAlign: block.align ?? "left" },
          ...(inline.length ? { content: inline } : {}),
        };
      }
      case "paragraph": {
        const inline = runsToTiptapInline(block.runs);
        return {
          type: "paragraph",
          attrs: { ...idAttr, textAlign: block.align ?? "left" },
          ...(inline.length ? { content: inline } : {}),
        };
      }
      case "bulletList":
        return {
          type: "bulletList",
          attrs: idAttr,
          content: listItemsToTiptap(block.items, "bulletList"),
        };
      case "orderedList":
        return {
          type: "orderedList",
          attrs: idAttr,
          content: listItemsToTiptap(block.items, "orderedList"),
        };
      case "taskList":
        return {
          type: "taskList",
          attrs: idAttr,
          content: block.items.map((item) => {
            const inline = runsToTiptapInline(item.runs);
            return {
              type: "taskItem",
              attrs: { checked: item.checked },
              content: [{ type: "paragraph", ...(inline.length ? { content: inline } : {}) }],
            };
          }),
        };
      case "table": {
        const hasHeader = block.headerRow !== false;
        return {
          type: "table",
          attrs: idAttr,
          content: block.rows.map((row, rowIdx) => ({
            type: "tableRow",
            content: row.cells.map((cell) => {
              const inline = runsToTiptapInline(cell.runs);
              return {
                type: hasHeader && rowIdx === 0 ? "tableHeader" : "tableCell",
                attrs: {
                  colspan: cell.colSpan ?? 1,
                  rowspan: cell.rowSpan ?? 1,
                  align: cell.align ?? null,
                  shading: cell.shading ?? null,
                },
                content: [{ type: "paragraph", ...(inline.length ? { content: inline } : {}) }],
              };
            }),
          })),
        };
      }
      case "callout": {
        const inline = runsToTiptapInline(block.runs);
        return {
          type: "callout",
          attrs: { ...idAttr, tone: block.tone, title: block.title ?? null },
          content: [{ type: "paragraph", ...(inline.length ? { content: inline } : {}) }],
        };
      }
      case "blockquote": {
        const inline = runsToTiptapInline(block.runs);
        return {
          type: "blockquote",
          attrs: idAttr,
          content: [{ type: "paragraph", ...(inline.length ? { content: inline } : {}) }],
        };
      }
      case "codeBlock":
        return {
          type: "codeBlock",
          attrs: { ...idAttr, language: block.language ?? null },
          ...(block.code ? { content: [{ type: "text", text: block.code }] } : {}),
        };
      case "toc":
        return {
          type: "toc",
          attrs: { ...idAttr, title: block.title ?? null, maxLevel: block.maxLevel ?? 3 },
        };
      case "image":
        return {
          type: "image",
          attrs: {
            ...idAttr,
            src: block.dataUri,
            alt: block.alt ?? null,
            caption: block.caption ?? null,
            widthPct: snapImageWidthPct(block.widthPct),
            align: block.align ?? "center",
          },
        };
      case "pageBreak":
        return { type: "pageBreak", attrs: idAttr };
      case "horizontalRule":
        return { type: "horizontalRule", attrs: idAttr };
    }
  });

  return {
    type: "doc",
    content: content.length > 0 ? content : [{ type: "paragraph" }],
  };
}

function tiptapInlineToRuns(nodes: readonly JSONContent[] | undefined): DocRun[] {
  if (!nodes?.length) return [{ text: "" }];
  const runs: DocRun[] = [];
  for (const node of nodes) {
    if (node.type === "hardBreak") {
      runs.push({ text: "\n" });
      continue;
    }
    if (node.type !== "text" || typeof node.text !== "string") continue;
    const run: DocRun = { text: node.text };
    for (const mark of node.marks ?? []) {
      switch (mark.type) {
        case "bold":
          run.bold = true;
          break;
        case "italic":
          run.italic = true;
          break;
        case "underline":
          run.underline = true;
          break;
        case "strike":
          run.strike = true;
          break;
        case "code":
          run.code = true;
          break;
        case "highlight":
          run.highlight = true;
          break;
        case "link": {
          const href = typeof mark.attrs?.href === "string" ? mark.attrs.href.trim() : "";
          if (isSafeDocLink(href)) run.link = href;
          break;
        }
      }
    }
    runs.push(run);
  }
  return runs.length > 0 ? runs : [{ text: "" }];
}

function extractParagraphRunsFromChildren(children: readonly JSONContent[] | undefined): DocRun[] {
  if (!children?.length) return [{ text: "" }];
  const out: DocRun[] = [];
  let paraIdx = 0;
  for (const child of children) {
    if (child.type === "paragraph" || child.type === "heading") {
      if (paraIdx > 0) out.push({ text: "\n" });
      out.push(...tiptapInlineToRuns(child.content));
      paraIdx += 1;
    }
  }
  return out.length > 0 ? out : [{ text: "" }];
}

function tiptapListItemsToDoc(nodes: readonly JSONContent[] | undefined, depth = 1): DocListItem[] {
  const out: DocListItem[] = [];
  for (const li of nodes ?? []) {
    if (li.type !== "listItem") continue;
    const kids = li.content ?? [];
    const firstPara = kids.find((c) => c.type === "paragraph");
    const runs = tiptapInlineToRuns(firstPara?.content);
    const nestedLists = kids.filter((c) => c.type === "bulletList" || c.type === "orderedList");
    let children: DocListItem[] | undefined;
    if (depth < 4 && nestedLists.length > 0) {
      children = nestedLists.flatMap((nl) => tiptapListItemsToDoc(nl.content, depth + 1));
    }
    out.push({ runs, ...(children?.length ? { children } : {}) });
  }
  return out.length > 0 ? out : [{ runs: [{ text: "" }] }];
}

function readAlignAttr(val: unknown): DocAlign | undefined {
  return val === "center" || val === "right" || val === "justify" ? val : undefined;
}

/** Converts a TipTap `doc` JSONContent tree back into a validated `DocBlueprint` v1, preserving metadata & block IDs. */
export function tiptapToBlueprint(doc: JSONContent, base: DocBlueprint): DocBlueprint {
  const usedIds = new Set<string>();
  let genCounter = 1;
  const resolveId = (raw: unknown): string => {
    const candidate = typeof raw === "string" && raw.trim() && raw.length <= 120 ? raw.trim() : null;
    if (candidate && !usedIds.has(candidate)) {
      usedIds.add(candidate);
      return candidate;
    }
    while (usedIds.has(`b_${genCounter}`)) genCounter += 1;
    const fresh = `b_${genCounter++}`;
    usedIds.add(fresh);
    return fresh;
  };

  // Remember original table column definitions by blockId so edits preserve exact column widths when column count is unchanged.
  const originalTableCols = new Map<string, { widthPct: number }[]>();
  for (const b of base.blocks) {
    if (b.type === "table" && b.columns) originalTableCols.set(b.id, b.columns);
  }

  const blocks: DocBlock[] = [];
  for (const node of doc.content ?? []) {
    const id = resolveId(node.attrs?.blockId);
    switch (node.type) {
      case "heading": {
        const rawLvl = Number(node.attrs?.level);
        const level: 1 | 2 | 3 | 4 = rawLvl === 1 || rawLvl === 2 || rawLvl === 3 || rawLvl === 4 ? rawLvl : 1;
        const align = readAlignAttr(node.attrs?.textAlign);
        blocks.push({
          id,
          type: "heading",
          level,
          runs: tiptapInlineToRuns(node.content),
          ...(align ? { align } : {}),
        });
        break;
      }
      case "paragraph": {
        const align = readAlignAttr(node.attrs?.textAlign);
        blocks.push({
          id,
          type: "paragraph",
          runs: tiptapInlineToRuns(node.content),
          ...(align ? { align } : {}),
        });
        break;
      }
      case "bulletList":
        blocks.push({ id, type: "bulletList", items: tiptapListItemsToDoc(node.content) });
        break;
      case "orderedList":
        blocks.push({ id, type: "orderedList", items: tiptapListItemsToDoc(node.content) });
        break;
      case "taskList": {
        const items = (node.content ?? [])
          .filter((c) => c.type === "taskItem")
          .map((ti) => ({
            checked: Boolean(ti.attrs?.checked),
            runs: extractParagraphRunsFromChildren(ti.content),
          }));
        blocks.push({ id, type: "taskList", items: items.length > 0 ? items : [{ checked: false, runs: [{ text: "" }] }] });
        break;
      }
      case "table": {
        const rawRows = (node.content ?? []).filter((r) => r.type === "tableRow");
        let headerRow = false;
        const rows: DocTableRow[] = [];
        rawRows.forEach((tr, rowIdx) => {
          const rawCells = (tr.content ?? []).filter((c) => c.type === "tableCell" || c.type === "tableHeader");
          if (rowIdx === 0 && rawCells.length > 0 && rawCells.every((c) => c.type === "tableHeader")) {
            headerRow = true;
          }
          const cells: DocTableCell[] = rawCells.map((cell) => {
            const colSpan = Number(cell.attrs?.colspan);
            const rowSpan = Number(cell.attrs?.rowspan);
            const align =
              cell.attrs?.align === "left" || cell.attrs?.align === "center" || cell.attrs?.align === "right" || cell.attrs?.align === "justify"
                ? (cell.attrs.align as DocAlign)
                : undefined;
            const rawShading = typeof cell.attrs?.shading === "string" ? cell.attrs.shading : undefined;
            const shading = rawShading && /^[0-9a-fA-F]{6}$/.test(rawShading) ? rawShading : undefined;
            return {
              runs: extractParagraphRunsFromChildren(cell.content),
              ...(align ? { align } : {}),
              ...(Number.isInteger(colSpan) && colSpan > 1 && colSpan <= 30 ? { colSpan } : {}),
              ...(Number.isInteger(rowSpan) && rowSpan > 1 && rowSpan <= 100 ? { rowSpan } : {}),
              ...(shading ? { shading } : {}),
            };
          });
          if (cells.length > 0) rows.push({ cells });
        });
        if (rows.length > 0) {
          const colCount = rows[0]!.cells.reduce((acc, c) => acc + (c.colSpan ?? 1), 0);
          const preservedCols = originalTableCols.get(id);
          blocks.push({
            id,
            type: "table",
            headerRow,
            ...(preservedCols && preservedCols.length === colCount ? { columns: preservedCols } : {}),
            rows,
          });
        }
        break;
      }
      case "callout": {
        const rawTone = node.attrs?.tone;
        const tone: DocCalloutTone = rawTone === "warning" || rawTone === "success" || rawTone === "note" ? rawTone : "info";
        const title = typeof node.attrs?.title === "string" && node.attrs.title.trim() ? node.attrs.title.trim() : undefined;
        blocks.push({
          id,
          type: "callout",
          tone,
          ...(title ? { title } : {}),
          runs: extractParagraphRunsFromChildren(node.content),
        });
        break;
      }
      case "blockquote":
        blocks.push({ id, type: "blockquote", runs: extractParagraphRunsFromChildren(node.content) });
        break;
      case "codeBlock": {
        const language = typeof node.attrs?.language === "string" && node.attrs.language.trim() ? node.attrs.language.trim() : undefined;
        const code = (node.content ?? []).map((c) => (typeof c.text === "string" ? c.text : "")).join("");
        blocks.push({ id, type: "codeBlock", ...(language ? { language } : {}), code });
        break;
      }
      case "toc": {
        const title = typeof node.attrs?.title === "string" && node.attrs.title.trim() ? node.attrs.title.trim() : undefined;
        const rawMax = Number(node.attrs?.maxLevel);
        const maxLevel: 1 | 2 | 3 = rawMax === 1 || rawMax === 2 || rawMax === 3 ? rawMax : 3;
        blocks.push({ id, type: "toc", ...(title ? { title } : {}), maxLevel });
        break;
      }
      case "image": {
        const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
        if (!isSafeDocxRasterDataUri(src)) break;
        const alt = typeof node.attrs?.alt === "string" && node.attrs.alt.trim() ? node.attrs.alt.trim() : undefined;
        const caption = typeof node.attrs?.caption === "string" && node.attrs.caption.trim() ? node.attrs.caption.trim() : undefined;
        const widthPct = snapImageWidthPct(Number(node.attrs?.widthPct));
        const align = node.attrs?.align === "left" || node.attrs?.align === "right" ? node.attrs.align : "center";
        blocks.push({
          id,
          type: "image",
          dataUri: src,
          ...(alt ? { alt } : {}),
          ...(caption ? { caption } : {}),
          widthPct,
          align,
        });
        break;
      }
      case "pageBreak":
        blocks.push({ id, type: "pageBreak" });
        break;
      case "horizontalRule":
        blocks.push({ id, type: "horizontalRule" });
        break;
    }
  }

  if (blocks.length === 0) {
    blocks.push({ id: "b_1", type: "paragraph", runs: [{ text: "" }] });
  }

  return DocBlueprint.parse({
    version: 1,
    meta: base.meta,
    page: base.page,
    headerFooter: base.headerFooter,
    theme: base.theme,
    blocks: blocks.slice(0, 2000),
  });
}

/** Deterministic canonical JSON string for exact dirty tracking without false positives. */
export function canonicalBlueprintJson(blueprint: DocBlueprint): string {
  return JSON.stringify(blueprint);
}

/** Extracts H1–H3 outline entries with block indices from a TipTap JSON document. */
export interface DocHeadingOutlineItem {
  readonly index: number;
  readonly level: 1 | 2 | 3;
  readonly text: string;
  readonly blockId?: string;
}

export function extractOutlineHeadings(doc: JSONContent): DocHeadingOutlineItem[] {
  const out: DocHeadingOutlineItem[] = [];
  let idx = 0;
  for (const node of doc.content ?? []) {
    if (node.type === "heading") {
      const lvl = Number(node.attrs?.level);
      if (lvl === 1 || lvl === 2 || lvl === 3) {
        const text = (node.content ?? []).map((c) => (typeof c.text === "string" ? c.text : "")).join("").trim();
        if (text) {
          out.push({
            index: idx,
            level: lvl,
            text,
            ...(typeof node.attrs?.blockId === "string" ? { blockId: node.attrs.blockId } : {}),
          });
        }
      }
      idx += 1;
    }
  }
  return out;
}
