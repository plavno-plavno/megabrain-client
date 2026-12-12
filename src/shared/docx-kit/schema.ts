import { z } from "zod";
import { isSafeDocLink, isSafeDocxRasterDataUri } from "./sanitize";

// Disable Zod v4 JIT (`new Function`) probing in renderer contexts so strict CSP (`script-src 'self'`) emits zero violations.
if (typeof window !== "undefined") {
  z.config({ jitless: true });
}

export const DocTheme = z.enum(["corporate", "minimal", "legal"]);
export type DocTheme = z.infer<typeof DocTheme>;

export const DocAlign = z.enum(["left", "center", "right", "justify"]);
export type DocAlign = z.infer<typeof DocAlign>;

export const DocImageAlign = z.enum(["left", "center", "right"]);
export type DocImageAlign = z.infer<typeof DocImageAlign>;

export const DocPageSize = z.enum(["A4", "Letter"]);
export type DocPageSize = z.infer<typeof DocPageSize>;

export const DocPageOrientation = z.enum(["portrait", "landscape"]);
export type DocPageOrientation = z.infer<typeof DocPageOrientation>;

export const DocPageMargins = z.enum(["normal", "narrow", "wide"]);
export type DocPageMargins = z.infer<typeof DocPageMargins>;

export const DocFidelity = z.enum(["lossless", "imported"]);
export type DocFidelity = z.infer<typeof DocFidelity>;

export const DocImportWarning = z.enum([
  "smartart",
  "floating_shapes",
  "macros",
  "track_changes",
  "comments",
  "unsupported_elements",
]);
export type DocImportWarning = z.infer<typeof DocImportWarning>;

export const DocTemplateId = z.enum(["blank", "memo", "report", "meeting_notes"]);
export type DocTemplateId = z.infer<typeof DocTemplateId>;

export const DocCalloutTone = z.enum(["info", "warning", "success", "note"]);
export type DocCalloutTone = z.infer<typeof DocCalloutTone>;

export const SafeDocLink = z
  .string()
  .min(1)
  .max(4096)
  .refine(isSafeDocLink, { message: "only http:, https:, and mailto: links are allowed" });

export const SafeRasterDataUri = z
  .string()
  .max(3_000_000)
  .refine(isSafeDocxRasterDataUri, { message: "only PNG, JPEG, or WebP data URIs up to 2 MiB are allowed" });

export const DocHighlight = z.union([z.boolean(), z.enum(["yellow", "green", "blue", "pink"])]);
export type DocHighlight = z.infer<typeof DocHighlight>;

export const DocRun = z
  .object({
    text: z.string().max(100_000),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    strike: z.boolean().optional(),
    code: z.boolean().optional(),
    highlight: DocHighlight.optional(),
    link: SafeDocLink.optional(),
  })
  .strict();
export type DocRun = z.infer<typeof DocRun>;

export interface DocListItem {
  runs: DocRun[];
  level?: number;
  children?: DocListItem[];
}

function listItemSchemaAtDepth(depth: number): z.ZodType<DocListItem> {
  if (depth >= 4) {
    return z
      .object({
        runs: z.array(DocRun).max(500),
        level: z.number().int().min(0).max(4).optional(),
      })
      .strict();
  }
  return z
    .object({
      runs: z.array(DocRun).max(500),
      level: z.number().int().min(0).max(4).optional(),
      children: z.array(listItemSchemaAtDepth(depth + 1)).max(200).optional(),
    })
    .strict();
}

export const DocListItemSchema: z.ZodType<DocListItem> = listItemSchemaAtDepth(1);

export const DocTaskItem = z
  .object({
    checked: z.boolean(),
    runs: z.array(DocRun).max(500),
  })
  .strict();
export type DocTaskItem = z.infer<typeof DocTaskItem>;

export const DocTableCell = z
  .object({
    runs: z.array(DocRun).max(500),
    align: DocAlign.optional(),
    colSpan: z.number().int().min(1).max(50).optional(),
    rowSpan: z.number().int().min(1).max(200).optional(),
    shading: z.string().regex(/^#?[0-9a-fA-F]{6}$/).optional(),
  })
  .strict();
export type DocTableCell = z.infer<typeof DocTableCell>;

export const DocTableRow = z
  .object({
    cells: z.array(DocTableCell).min(1).max(50),
  })
  .strict();
export type DocTableRow = z.infer<typeof DocTableRow>;

export const DocTableColumn = z
  .object({
    widthPct: z.number().finite().positive().max(100),
    align: DocAlign.optional(),
  })
  .strict();
export type DocTableColumn = z.infer<typeof DocTableColumn>;

export const BlockId = z.string().min(1).max(120);

export const DocHeadingBlock = z
  .object({
    id: BlockId,
    type: z.literal("heading"),
    level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    runs: z.array(DocRun).max(500),
    align: DocAlign.optional(),
  })
  .strict();

export const DocParagraphBlock = z
  .object({
    id: BlockId,
    type: z.literal("paragraph"),
    runs: z.array(DocRun).max(500),
    align: DocAlign.optional(),
  })
  .strict();

export const DocBulletListBlock = z
  .object({
    id: BlockId,
    type: z.literal("bulletList"),
    items: z.array(DocListItemSchema).min(1).max(500),
  })
  .strict();

export const DocOrderedListBlock = z
  .object({
    id: BlockId,
    type: z.literal("orderedList"),
    items: z.array(DocListItemSchema).min(1).max(500),
  })
  .strict();

export const DocTaskListBlock = z
  .object({
    id: BlockId,
    type: z.literal("taskList"),
    items: z.array(DocTaskItem).min(1).max(500),
  })
  .strict();

export const DocTableBlock = z
  .object({
    id: BlockId,
    type: z.literal("table"),
    headerRow: z.boolean().optional(),
    columns: z.array(DocTableColumn).min(1).max(50).optional(),
    rows: z.array(DocTableRow).min(1).max(500),
    caption: z.string().max(300).optional(),
  })
  .strict();

export const DocCalloutBlock = z
  .object({
    id: BlockId,
    type: z.literal("callout"),
    tone: DocCalloutTone,
    title: z.string().max(300).optional(),
    runs: z.array(DocRun).max(500),
  })
  .strict();

export const DocBlockquoteBlock = z
  .object({
    id: BlockId,
    type: z.literal("blockquote"),
    runs: z.array(DocRun).max(500),
    attribution: z.string().max(200).optional(),
  })
  .strict();

export const DocCodeBlock = z
  .object({
    id: BlockId,
    type: z.literal("codeBlock"),
    language: z.string().max(64).optional(),
    code: z.string().max(200_000),
  })
  .strict();

export const DocTocBlock = z
  .object({
    id: BlockId,
    type: z.literal("toc"),
    title: z.string().max(300).optional(),
    maxLevel: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  })
  .strict();

export const DocImageBlock = z
  .object({
    id: BlockId,
    type: z.literal("image"),
    dataUri: SafeRasterDataUri,
    alt: z.string().max(500).optional(),
    caption: z.string().max(500).optional(),
    widthPct: z.number().finite().min(5).max(100).optional(),
    widthPx: z.number().int().min(1).max(4000).optional(),
    heightPx: z.number().int().min(1).max(4000).optional(),
    align: DocImageAlign.optional(),
  })
  .strict();

export const DocPageBreakBlock = z
  .object({
    id: BlockId,
    type: z.literal("pageBreak"),
  })
  .strict();

export const DocHorizontalRuleBlock = z
  .object({
    id: BlockId,
    type: z.literal("horizontalRule"),
  })
  .strict();

export const DocBlock = z.discriminatedUnion("type", [
  DocHeadingBlock,
  DocParagraphBlock,
  DocBulletListBlock,
  DocOrderedListBlock,
  DocTaskListBlock,
  DocTableBlock,
  DocCalloutBlock,
  DocBlockquoteBlock,
  DocCodeBlock,
  DocTocBlock,
  DocImageBlock,
  DocPageBreakBlock,
  DocHorizontalRuleBlock,
]);
export type DocBlock = z.infer<typeof DocBlock>;

export const DocMeta = z
  .object({
    title: z.string().max(500).optional(),
    subtitle: z.string().max(1000).optional(),
    author: z.string().max(200).optional(),
    subject: z.string().max(500).optional(),
    date: z.string().max(100).optional(),
  })
  .strict();
export type DocMeta = z.infer<typeof DocMeta>;

export const DocPage = z
  .object({
    size: DocPageSize.default("A4"),
    orientation: DocPageOrientation.default("portrait"),
    margins: DocPageMargins.default("normal"),
  })
  .strict();
export type DocPage = z.infer<typeof DocPage>;

export const DocHeaderFooter = z
  .object({
    headerText: z.string().max(500).optional(),
    footerText: z.string().max(500).optional(),
    showPageNumbers: z.boolean().optional(),
    differentFirstPage: z.boolean().optional(),
  })
  .strict();
export type DocHeaderFooter = z.infer<typeof DocHeaderFooter>;

export const DocBlueprint = z
  .object({
    version: z.literal(1),
    meta: DocMeta.default({}),
    page: DocPage.default({ size: "A4", orientation: "portrait", margins: "normal" }),
    headerFooter: DocHeaderFooter.default({}),
    theme: DocTheme.default("corporate"),
    blocks: z.array(DocBlock).min(1).max(2000),
  })
  .strict()
  .superRefine((bp, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < bp.blocks.length; i++) {
      const b = bp.blocks[i]!;
      if (seen.has(b.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["blocks", i, "id"],
          message: `duplicate block id: ${b.id}`,
        });
      }
      seen.add(b.id);
    }
  });
export type DocBlueprint = z.infer<typeof DocBlueprint>;
export type DocBlueprintInput = z.input<typeof DocBlueprint>;

/** Canonical ZIP entry storing the embedded lossless blueprint inside `.docx`. */
export const BLUEPRINT_ZIP_ENTRY = "megabrain/blueprint.json";

export const EmbeddedBlueprintPayload = z
  .object({
    version: z.literal(1),
    documentXmlSha256: z.string().regex(/^[0-9a-f]{64}$/i),
    blueprint: DocBlueprint,
  })
  .strict();
export type EmbeddedBlueprintPayload = z.infer<typeof EmbeddedBlueprintPayload>;
