import { createHash } from "node:crypto";
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageBreak,
  PageNumber,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableOfContents,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
  type IParagraphOptions,
  type ParagraphChild,
} from "docx";
import JSZip from "jszip";
import { DocxKitError } from "./errors.js";
import { DOCX_MAX_BYTES } from "./sanitize.js";
import {
  BLUEPRINT_ZIP_ENTRY,
  DocBlueprint,
  type DocAlign,
  type DocBlock,
  type DocListItem,
  type DocRun,
} from "./schema.js";
import { countSections, countWords, estimatePageCount, extractPlainText } from "./stats.js";
import { DOC_THEMES, type DocThemeTokens } from "./themes.js";

export interface CompiledDocx {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly documentXmlSha256: string;
  readonly plainText: string;
  readonly wordCount: number;
  readonly sectionsCount: number;
  readonly estimatedPages: number;
}

const ALIGN_MAP: Readonly<Record<DocAlign, (typeof AlignmentType)[keyof typeof AlignmentType]>> = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.JUSTIFIED,
};

const HEADING_MAP = {
  1: HeadingLevel.HEADING_1,
  2: HeadingLevel.HEADING_2,
  3: HeadingLevel.HEADING_3,
  4: HeadingLevel.HEADING_4,
} as const;

function pageMetrics(page: DocBlueprint["page"]): {
  widthTwips: number;
  heightTwips: number;
  marginTwips: number;
  contentWidthTwips: number;
  orientation: (typeof PageOrientation)[keyof typeof PageOrientation];
} {
  const shortSide = page.size === "Letter" ? 12240 : 11906;
  const longSide = page.size === "Letter" ? 15840 : 16838;
  const isLandscape = page.orientation === "landscape";
  const widthTwips = isLandscape ? longSide : shortSide;
  const heightTwips = isLandscape ? shortSide : longSide;
  const marginTwips = page.margins === "narrow" ? 720 : page.margins === "wide" ? 2160 : 1440;
  return {
    widthTwips,
    heightTwips,
    marginTwips,
    contentWidthTwips: Math.max(2000, widthTwips - marginTwips * 2),
    orientation: isLandscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
  };
}

function makeTextRun(run: DocRun, theme: DocThemeTokens, overrides?: { italic?: boolean; bold?: boolean; color?: string }): TextRun {
  return new TextRun({
    text: run.text,
    bold: overrides?.bold ?? run.bold,
    italics: overrides?.italic ?? run.italic,
    underline: run.underline ? {} : undefined,
    strike: run.strike,
    highlight: mapHighlightColor(run.highlight),
    font: run.code ? theme.codeFont : theme.bodyFont,
    size: run.code ? Math.max(18, theme.bodySizeHalfPt - 2) : theme.bodySizeHalfPt,
    color: overrides?.color ?? (run.link ? "1D4ED8" : theme.textColor),
    shading: run.code ? { type: ShadingType.CLEAR, fill: theme.codeFill } : undefined,
  });
}

function makeRunChildren(runs: readonly DocRun[], theme: DocThemeTokens, overrides?: { italic?: boolean; bold?: boolean; color?: string }): ParagraphChild[] {
  if (runs.length === 0) return [new TextRun({ text: "" })];
  const out: ParagraphChild[] = [];
  for (const run of runs) {
    const tr = makeTextRun(run, theme, overrides);
    if (run.link) {
      out.push(
        new ExternalHyperlink({
          link: run.link,
          children: [
            new TextRun({
              text: run.text,
              bold: overrides?.bold ?? run.bold,
              italics: overrides?.italic ?? run.italic,
              underline: {},
              strike: run.strike,
              highlight: mapHighlightColor(run.highlight),
              font: run.code ? theme.codeFont : theme.bodyFont,
              size: run.code ? Math.max(18, theme.bodySizeHalfPt - 2) : theme.bodySizeHalfPt,
              color: "1D4ED8",
            }),
          ],
        }),
      );
    } else {
      out.push(tr);
    }
  }
  return out;
}

function makeHeaderFooterParagraph(text: string, theme: DocThemeTokens): Paragraph {
  const parts = text.split(/(\{page\}|\{pages\})/g);
  const children: TextRun[] = [];
  for (const part of parts) {
    if (!part) continue;
    if (part === "{page}") {
      children.push(new TextRun({ children: [PageNumber.CURRENT], font: theme.bodyFont, size: 18, color: theme.mutedColor }));
    } else if (part === "{pages}") {
      children.push(new TextRun({ children: [PageNumber.TOTAL_PAGES], font: theme.bodyFont, size: 18, color: theme.mutedColor }));
    } else {
      children.push(new TextRun({ text: part, font: theme.bodyFont, size: 18, color: theme.mutedColor }));
    }
  }
  return new Paragraph({
    alignment: AlignmentType.RIGHT,
    children: children.length > 0 ? children : [new TextRun({ text: "" })],
  });
}

function mapHighlightColor(h: DocRun["highlight"]): "yellow" | "green" | "cyan" | "magenta" | undefined {
  if (!h) return undefined;
  if (h === true || h === "yellow") return "yellow";
  if (h === "green") return "green";
  if (h === "blue") return "cyan";
  if (h === "pink") return "magenta";
  return "yellow";
}

function flattenListItems(
  items: readonly DocListItem[],
  reference: "mb-bullet" | "mb-ordered",
  level: number,
  theme: DocThemeTokens,
): Paragraph[] {
  const out: Paragraph[] = [];
  for (const item of items) {
    const clampedLevel = Math.min(item.level ?? level, 3);
    out.push(
      new Paragraph({
        numbering: { reference, level: clampedLevel },
        children: makeRunChildren(item.runs, theme),
        spacing: { after: 60 },
      }),
    );
    if (item.children?.length) {
      out.push(...flattenListItems(item.children, reference, clampedLevel + 1, theme));
    }
  }
  return out;
}

function parseImageDimensions(bytes: Uint8Array, mime: "image/png" | "image/jpeg"): { width: number; height: number } {
  if (mime === "image/png" && bytes.byteLength >= 24) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const w = view.getUint32(16, false);
    const h = view.getUint32(20, false);
    if (w > 0 && h > 0 && w <= 20_000 && h <= 20_000) return { width: w, height: h };
  }
  if (mime === "image/jpeg" && bytes.byteLength >= 4) {
    let offset = 2;
    while (offset + 9 < bytes.byteLength) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1]!;
      offset += 2;
      if (marker === 0xd9 || marker === 0xda) break;
      const len = (bytes[offset]! << 8) | bytes[offset + 1]!;
      if (len < 2 || offset + len > bytes.byteLength) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const h = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
        const w = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        if (w > 0 && h > 0 && w <= 20_000 && h <= 20_000) return { width: w, height: h };
        break;
      }
      offset += len;
    }
  }
  return { width: 480, height: 300 };
}

function compileBlock(
  block: DocBlock,
  theme: DocThemeTokens,
  contentWidthTwips: number,
): (Paragraph | Table | TableOfContents)[] {
  switch (block.type) {
    case "heading": {
      const sizeByLevel = { 1: 36, 2: 28, 3: 24, 4: 22 } as const;
      const children: ParagraphChild[] =
        block.runs.length === 0
          ? [new TextRun({ text: "" })]
          : block.runs.map((r) =>
              new TextRun({
                text: r.text,
                bold: r.bold ?? true,
                italics: r.italic,
                underline: r.underline ? {} : undefined,
                strike: r.strike,
                highlight: mapHighlightColor(r.highlight),
                font: theme.headingFont,
                size: sizeByLevel[block.level],
                color: theme.accentColor,
              }),
            );
      return [
        new Paragraph({
          heading: HEADING_MAP[block.level],
          alignment: block.align ? ALIGN_MAP[block.align] : undefined,
          spacing: { before: block.level === 1 ? 240 : 180, after: 120 },
          children,
        }),
      ];
    }
    case "paragraph":
      return [
        new Paragraph({
          alignment: block.align ? ALIGN_MAP[block.align] : undefined,
          spacing: { after: 120 },
          children: makeRunChildren(block.runs, theme),
        }),
      ];
    case "bulletList":
      return flattenListItems(block.items, "mb-bullet", 0, theme);
    case "orderedList":
      return flattenListItems(block.items, "mb-ordered", 0, theme);
    case "taskList":
      return block.items.map(
        (item) =>
          new Paragraph({
            indent: { left: 360 },
            spacing: { after: 60 },
            children: [
              new TextRun({ text: item.checked ? "☑ " : "☐ ", font: theme.bodyFont, size: theme.bodySizeHalfPt, color: theme.accentColor }),
              ...makeRunChildren(item.runs, theme),
            ],
          }),
      );
    case "table": {
      const maxCols = Math.max(
        1,
        block.columns?.length ?? 0,
        ...block.rows.map((r) => r.cells.reduce((acc, c) => acc + (c.colSpan ?? 1), 0)),
      );
      const rawPcts =
        block.columns && block.columns.length === maxCols
          ? block.columns.map((c) => c.widthPct)
          : Array.from({ length: maxCols }, () => 100 / maxCols);
      const totalPct = rawPcts.reduce((a, b) => a + b, 0) || 100;
      const colWidths = rawPcts.map((pct) => Math.max(400, Math.round((pct / totalPct) * contentWidthTwips)));
      const border = { style: BorderStyle.SINGLE, size: 4, color: theme.tableBorderColor };
      const hasHeader = block.headerRow !== false;

      const rows = block.rows.map((row, rowIndex) => {
        const isHeaderRow = hasHeader && rowIndex === 0;
        let colCursor = 0;
        const cells = row.cells.map((cell) => {
          const span = Math.max(1, cell.colSpan ?? 1);
          let cellWidth = 0;
          for (let i = 0; i < span; i++) {
            cellWidth += colWidths[Math.min(colCursor + i, colWidths.length - 1)] ?? Math.round(contentWidthTwips / maxCols);
          }
          colCursor += span;
          const rawFill = cell.shading ? cell.shading.replace(/^#/, "") : undefined;
          const fill = rawFill ?? (isHeaderRow ? theme.tableHeaderFill : undefined);
          return new TableCell({
            width: { size: cellWidth, type: WidthType.DXA },
            columnSpan: cell.colSpan && cell.colSpan > 1 ? cell.colSpan : undefined,
            rowSpan: cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : undefined,
            verticalAlign: VerticalAlign.CENTER,
            shading: fill ? { type: ShadingType.CLEAR, fill } : undefined,
            margins: { top: 80, bottom: 80, left: 120, right: 120 },
            children: [
              new Paragraph({
                alignment: cell.align ? ALIGN_MAP[cell.align] : undefined,
                children: makeRunChildren(cell.runs, theme, isHeaderRow ? { bold: true, color: theme.tableHeaderText } : undefined),
              }),
            ],
          });
        });
        return new TableRow({
          tableHeader: isHeaderRow,
          children: cells,
        });
      });

      return [
        new Table({
          width: { size: contentWidthTwips, type: WidthType.DXA },
          columnWidths: colWidths,
          layout: TableLayoutType.FIXED,
          borders: {
            top: border,
            bottom: border,
            left: border,
            right: border,
            insideHorizontal: border,
            insideVertical: border,
          },
          rows,
        }),
        new Paragraph({ spacing: { after: 80 }, children: [new TextRun({ text: "" })] }),
      ];
    }
    case "callout": {
      const style = theme.calloutStyles[block.tone];
      const cellParagraphs: Paragraph[] = [];
      if (block.title?.trim()) {
        cellParagraphs.push(
          new Paragraph({
            spacing: { after: 60 },
            children: [
              new TextRun({
                text: block.title.trim(),
                bold: true,
                font: theme.headingFont,
                size: theme.bodySizeHalfPt,
                color: style.title,
              }),
            ],
          }),
        );
      }
      cellParagraphs.push(
        new Paragraph({
          children: makeRunChildren(block.runs, theme),
        }),
      );
      const noneBorder = { style: BorderStyle.NONE, size: 0, color: "auto" };
      return [
        new Table({
          width: { size: contentWidthTwips, type: WidthType.DXA },
          columnWidths: [contentWidthTwips],
          layout: TableLayoutType.FIXED,
          borders: {
            top: noneBorder,
            bottom: noneBorder,
            right: noneBorder,
            insideHorizontal: noneBorder,
            insideVertical: noneBorder,
            left: { style: BorderStyle.SINGLE, size: 24, color: style.border },
          },
          rows: [
            new TableRow({
              children: [
                new TableCell({
                  width: { size: contentWidthTwips, type: WidthType.DXA },
                  shading: { type: ShadingType.CLEAR, fill: style.fill },
                  margins: { top: 120, bottom: 120, left: 180, right: 160 },
                  children: cellParagraphs,
                }),
              ],
            }),
          ],
        }),
        new Paragraph({ spacing: { after: 80 }, children: [new TextRun({ text: "" })] }),
      ];
    }
    case "blockquote":
      return [
        new Paragraph({
          indent: { left: 480 },
          border: {
            left: { style: BorderStyle.SINGLE, size: 18, color: theme.tableBorderColor, space: 12 },
          },
          spacing: { before: 80, after: 120 },
          children: makeRunChildren(block.runs, theme, { italic: true, color: theme.mutedColor }),
        }),
      ];
    case "codeBlock": {
      const lines = block.code.split(/\r?\n/);
      const children: TextRun[] = [];
      lines.forEach((line, idx) => {
        children.push(
          new TextRun({
            text: line,
            font: theme.codeFont,
            size: Math.max(18, theme.bodySizeHalfPt - 4),
            color: theme.textColor,
            break: idx > 0 ? 1 : undefined,
          }),
        );
      });
      return [
        new Paragraph({
          shading: { type: ShadingType.CLEAR, fill: theme.codeFill },
          border: {
            top: { style: BorderStyle.SINGLE, size: 4, color: theme.tableBorderColor },
            bottom: { style: BorderStyle.SINGLE, size: 4, color: theme.tableBorderColor },
            left: { style: BorderStyle.SINGLE, size: 4, color: theme.tableBorderColor },
            right: { style: BorderStyle.SINGLE, size: 4, color: theme.tableBorderColor },
          },
          indent: { left: 160, right: 160 },
          spacing: { before: 80, after: 120 },
          children,
        }),
      ];
    }
    case "toc": {
      const out: (Paragraph | TableOfContents)[] = [];
      if (block.title?.trim()) {
        out.push(
          new Paragraph({
            spacing: { before: 120, after: 80 },
            children: [
              new TextRun({
                text: block.title.trim(),
                bold: true,
                font: theme.headingFont,
                size: 26,
                color: theme.accentColor,
              }),
            ],
          }),
        );
      }
      out.push(
        new TableOfContents(block.title?.trim() || "Table of Contents", {
          hyperlink: true,
          headingStyleRange: `1-${block.maxLevel ?? 3}`,
        }),
      );
      return out;
    }
    case "image": {
      const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(block.dataUri);
      const align = block.align ? ALIGN_MAP[block.align] : AlignmentType.CENTER;
      const out: Paragraph[] = [];
      if (match?.[1] && match[2] && (match[1] === "png" || match[1] === "jpeg")) {
        const mime = match[1] === "png" ? "image/png" : "image/jpeg";
        const imgBytes = new Uint8Array(Buffer.from(match[2], "base64"));
        const dims = parseImageDimensions(imgBytes, mime);
        const maxPx = Math.round((contentWidthTwips / 15) * ((block.widthPct ?? 100) / 100));
        const targetWidth = Math.max(48, Math.min(maxPx, dims.width));
        const targetHeight = Math.max(32, Math.round((targetWidth / Math.max(1, dims.width)) * dims.height));
        out.push(
          new Paragraph({
            alignment: align,
            spacing: { before: 80, after: block.caption ? 40 : 120 },
            children: [
              new ImageRun({
                type: match[1] === "png" ? "png" : "jpg",
                data: imgBytes,
                transformation: { width: targetWidth, height: targetHeight },
                altText: block.alt ? { title: block.alt, description: block.alt, name: block.id } : undefined,
              }),
            ],
          }),
        );
      } else {
        out.push(
          new Paragraph({
            alignment: align,
            spacing: { before: 80, after: block.caption ? 40 : 120 },
            children: [
              new TextRun({
                text: `[${block.alt || "Image"}]`,
                italics: true,
                font: theme.bodyFont,
                size: theme.bodySizeHalfPt,
                color: theme.mutedColor,
              }),
            ],
          }),
        );
      }
      if (block.caption?.trim()) {
        out.push(
          new Paragraph({
            alignment: align,
            spacing: { after: 120 },
            children: [
              new TextRun({
                text: block.caption.trim(),
                italics: true,
                font: theme.bodyFont,
                size: 18,
                color: theme.mutedColor,
              }),
            ],
          }),
        );
      }
      return out;
    }
    case "pageBreak":
      return [new Paragraph({ children: [new PageBreak()] })];
    case "horizontalRule": {
      const opts: IParagraphOptions = {
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: theme.tableBorderColor, space: 4 } },
        spacing: { before: 120, after: 120 },
        children: [new TextRun({ text: "" })],
      };
      return [new Paragraph(opts)];
    }
  }
}

/** Compiles a canonical `DocBlueprint` v1 into a valid OOXML `.docx` containing `megabrain/blueprint.json`. */
export async function compileDocx(input: DocBlueprint): Promise<CompiledDocx> {
  const parsedRes = DocBlueprint.safeParse(input);
  if (!parsedRes.success) {
    throw new DocxKitError("INVALID_BLUEPRINT", parsedRes.error.issues.map((i) => i.message).join("; "));
  }
  const blueprint = parsedRes.data;
  const theme = DOC_THEMES[blueprint.theme];
  const metrics = pageMetrics(blueprint.page);

  const children: (Paragraph | Table | TableOfContents)[] = [];
  let hasToc = false;
  for (const block of blueprint.blocks) {
    if (block.type === "toc") hasToc = true;
    children.push(...compileBlock(block, theme, metrics.contentWidthTwips));
  }

  const headerText = blueprint.headerFooter.headerText?.trim();
  const rawFooter = blueprint.headerFooter.footerText?.trim();
  const footerText =
    rawFooter || (blueprint.headerFooter.showPageNumbers && !headerText?.includes("{page}") ? "{page} / {pages}" : undefined);

  const headers = headerText
    ? {
        default: new Header({ children: [makeHeaderFooterParagraph(headerText, theme)] }),
        ...(blueprint.headerFooter.differentFirstPage ? { first: new Header({ children: [new Paragraph({ children: [] })] }) } : {}),
      }
    : undefined;
  const footers = footerText
    ? {
        default: new Footer({ children: [makeHeaderFooterParagraph(footerText, theme)] }),
        ...(blueprint.headerFooter.differentFirstPage ? { first: new Footer({ children: [new Paragraph({ children: [] })] }) } : {}),
      }
    : undefined;

  const doc = new Document({
    title: blueprint.meta.title,
    creator: blueprint.meta.author ?? "megabrain",
    description: blueprint.meta.subtitle,
    features: hasToc ? { updateFields: true } : undefined,
    styles: {
      default: {
        document: {
          run: {
            font: theme.bodyFont,
            size: theme.bodySizeHalfPt,
            color: theme.textColor,
          },
        },
      },
    },
    numbering: {
      config: [
        {
          reference: "mb-bullet",
          levels: [
            { level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } },
            { level: 1, format: LevelFormat.BULLET, text: "◦", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1080, hanging: 360 } } } },
            { level: 2, format: LevelFormat.BULLET, text: "▪", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1440, hanging: 360 } } } },
            { level: 3, format: LevelFormat.BULLET, text: "–", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1800, hanging: 360 } } } },
          ],
        },
        {
          reference: "mb-ordered",
          levels: [
            { level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720, hanging: 360 } } } },
            { level: 1, format: LevelFormat.LOWER_LETTER, text: "%2.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1080, hanging: 360 } } } },
            { level: 2, format: LevelFormat.LOWER_ROMAN, text: "%3.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1440, hanging: 360 } } } },
            { level: 3, format: LevelFormat.DECIMAL, text: "%4.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 1800, hanging: 360 } } } },
          ],
        },
      ],
    },
    sections: [
      {
        properties: {
          titlePage: blueprint.headerFooter.differentFirstPage ? true : undefined,
          page: {
            size: {
              width: metrics.widthTwips,
              height: metrics.heightTwips,
              orientation: metrics.orientation,
            },
            margin: {
              top: metrics.marginTwips,
              bottom: metrics.marginTwips,
              left: metrics.marginTwips,
              right: metrics.marginTwips,
            },
          },
        },
        headers,
        footers,
        children,
      },
    ],
  });

  const rawBuf = await Packer.toBuffer(doc);
  const zip = await JSZip.loadAsync(rawBuf);
  const docXmlEntry = zip.file("word/document.xml");
  if (!docXmlEntry) {
    throw new DocxKitError("invalid_docx", "generated docx is missing word/document.xml");
  }
  const docXmlBytes = await docXmlEntry.async("uint8array");
  const documentXmlSha256 = createHash("sha256").update(docXmlBytes).digest("hex");

  const payload = {
    version: 1 as const,
    documentXmlSha256,
    blueprint,
  };
  zip.file(BLUEPRINT_ZIP_ENTRY, JSON.stringify(payload));

  const bytes = await zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

  if (bytes.byteLength > DOCX_MAX_BYTES) {
    throw new DocxKitError("DOC_TOO_LARGE", `compiled docx exceeds 10 MiB limit (${bytes.byteLength} bytes)`);
  }

  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const plainText = extractPlainText(blueprint);
  const wordCount = countWords(plainText);
  const sectionsCount = countSections(blueprint);
  const estimatedPages = estimatePageCount(blueprint, wordCount);

  return { bytes, sha256, documentXmlSha256, plainText, wordCount, sectionsCount, estimatedPages };
}
