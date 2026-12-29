/**
 * Shared schemas and types for Space Context citations, anchors, per-page blocks,
 * indexing status events, and approval reasons (`space-context-stage-1`).
 * Mirrors `@megabrain/contracts` so the client works seamlessly across contract releases.
 * No Node.js or Electron dependencies.
 */
import { z } from "zod";

const ContextSpaceId = z.string().regex(/^[a-zA-Z0-9_:-]{1,128}$/);
const ContextFilePath = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^(inbox|docs|artifacts)\//)
  .refine((p) => !p.split("/").some((s) => s === ".." || s === "."));
export const ContextEntityId = z
  .string()
  .min(1)
  .max(200)
  .refine((v) => !v.includes("..") && !v.includes("\0") && !/\s/.test(v));

export const IndexStatus = z.enum(["queued", "indexing", "ready", "failed"]);
export type IndexStatus = z.infer<typeof IndexStatus>;

export const ContextLevel = z.enum(["personal", "thread", "space", "department", "company"]);
export type ContextLevel = z.infer<typeof ContextLevel>;

export const ContextSensitivity = z.enum(["public", "internal", "confidential"]);
export type ContextSensitivity = z.infer<typeof ContextSensitivity>;

export const ApprovalReason = z.enum(["policy", "local_read", "untrusted_context"]);
export type ApprovalReason = z.infer<typeof ApprovalReason>;

/** Structural citation anchor pointing to an exact PDF page, DOCX section, code line range, or message. */
export const ContextAnchor = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("pdf"),
    page: z.number().int().positive(),
    quote: z.string().max(500).optional(),
  }),
  z.object({
    kind: z.literal("doc"),
    heading: z.string().max(300).optional(),
    paragraph: z.number().int().nonnegative().optional(),
    quote: z.string().max(500).optional(),
  }),
  z.object({
    kind: z.literal("code"),
    lineStart: z.number().int().positive(),
    lineEnd: z.number().int().positive().optional(),
    quote: z.string().max(500).optional(),
  }),
  z.object({
    kind: z.literal("message"),
    threadId: z.string().min(1).max(200).optional(),
    conversationId: z.string().min(1).max(200).optional(),
    messageId: z.string().min(1).max(200),
    seq: z.number().int().positive().optional(),
  }),
  z.object({
    kind: z.literal("image"),
    bbox: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
    page: z.number().int().positive().optional(),
    quote: z.string().max(500).optional(),
  }),
  z.object({
    kind: z.literal("table"),
    sheet: z.string().min(1).max(200),
    rowStart: z.number().int().positive().optional(),
    rowEnd: z.number().int().positive().optional(),
    col: z.string().max(100).optional(),
  }),
  z.object({
    kind: z.literal("db"),
    connectionId: z.string().min(1).max(200),
    table: z.string().min(1).max(200),
  }),
  z.object({
    kind: z.literal("audio"),
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().nonnegative().optional(),
    speaker: z.string().max(200).optional(),
  }),
]);
export type ContextAnchor = z.infer<typeof ContextAnchor>;
export type PreviewAnchor = ContextAnchor;

/** Structured citation reference attached to assistant messages. */
export const CitationRef = z.object({
  index: z.number().int().positive(),
  citationId: z.string().min(1).max(64),
  sourceId: z.string().min(1).max(1024),
  scope: z.string().min(1).max(200),
  spaceId: z.string().min(1).max(200).optional(),
  filePath: z.string().min(1).max(1024).optional(),
  versionId: z.string().min(1).max(200).optional(),
  contextId: z.string().min(1).max(200).optional(),
  title: z.string().min(1).max(500),
  sectionPath: z.string().max(500).optional(),
  snippet: z.string().max(1000),
  anchor: ContextAnchor,
  verified: z.boolean().optional(),
  level: ContextLevel.optional(),
  expiresAt: z.iso.datetime().optional(),
  expired: z.boolean().optional(),
  sensitivity: ContextSensitivity.optional(),
  departmentName: z.string().max(200).optional(),
});
export type CitationRef = z.infer<typeof CitationRef>;

export const CitationsList = z.array(CitationRef).max(100);

/** Extracted structural block for anchored inline preview (e.g. PDF pages, recognized image regions). */
export const ContextBlock = z.object({
  blockIndex: z.number().int().nonnegative(),
  parentId: z.string().min(1).max(200),
  sectionPath: z.string().max(500),
  text: z.string(),
  modality: z.enum(["text", "transcript", "ocr", "vision", "table_schema", "db_catalog", "summary"]).optional(),
  anchor: ContextAnchor,
});
export type ContextBlock = z.infer<typeof ContextBlock>;

const requestId = z.string().min(1).max(200);

export const ContextBlocksResult = z.object({
  type: z.literal("context.blocks.result"),
  requestId,
  path: z.string().min(1).max(1024),
  mediaType: z.string().max(200),
  totalPages: z.number().int().positive().optional(),
  blocks: z.array(ContextBlock),
  verified: z.boolean().optional(),
  expiresAt: z.iso.datetime().optional(),
  sensitivity: ContextSensitivity.optional(),
});
export type ContextBlocksResult = z.infer<typeof ContextBlocksResult>;
export type ContextBlocksResponse = Omit<ContextBlocksResult, "type" | "requestId">;

export interface ContextBlocksReadOptions {
  readonly sourceScope?: string;
  readonly versionId?: string;
  readonly threadId?: string;
  readonly conversationId?: string;
}

// --- Stage 3: Named Contexts & Sharing (`live` / `snapshot`) ---------------------------------

export const ContextMemberRefType = z.enum(["file", "prefix", "thread", "connection", "dataset", "context"]);
export type ContextMemberRefType = z.infer<typeof ContextMemberRefType>;

export const ContextShareMode = z.enum(["live", "snapshot"]);
export type ContextShareMode = z.infer<typeof ContextShareMode>;

export const ContextShareTargetType = z.enum(["conversation", "thread", "space", "user", "department"]);
export type ContextShareTargetType = z.infer<typeof ContextShareTargetType>;

export const ContextMemberInput = z
  .object({
    refType: ContextMemberRefType,
    refScope: ContextEntityId.optional(),
    refId: z.string().min(1).max(1024),
    pinnedVersion: ContextEntityId.optional(),
    label: z.string().max(300).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.refType === "file" && !ContextFilePath.safeParse(v.refId).success) {
      ctx.addIssue({ code: "custom", path: ["refId"], message: "invalid file path" });
    }
    if (v.refId.includes("..") || v.refId.includes("\0")) {
      ctx.addIssue({ code: "custom", path: ["refId"], message: "invalid refId" });
    }
  });
export type ContextMemberInput = z.infer<typeof ContextMemberInput>;

export const ContextMember = z.object({
  refType: ContextMemberRefType,
  refScope: z.string().min(1).max(200),
  refId: z.string().min(1).max(1024),
  pinnedVersion: z.string().min(1).max(200).optional(),
  label: z.string().max(300).optional(),
  addedBy: z.string().min(1).max(200),
  addedAt: z.iso.datetime(),
});
export type ContextMember = z.infer<typeof ContextMember>;

export const ContextSnapshotMember = z.object({
  refType: ContextMemberRefType,
  refScope: z.string().min(1).max(200),
  refId: z.string().min(1).max(1024),
  versionId: z.string().min(1).max(200).optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  label: z.string().max(300).optional(),
});
export type ContextSnapshotMember = z.infer<typeof ContextSnapshotMember>;

export const ContextSnapshotRecord = z.object({
  id: z.string().min(1).max(200),
  contextId: z.string().min(1).max(200),
  members: z.array(ContextSnapshotMember),
  createdBy: z.string().min(1).max(200),
  createdAt: z.iso.datetime(),
});
export type ContextSnapshotRecord = z.infer<typeof ContextSnapshotRecord>;

export const ContextShareRecord = z.object({
  id: z.string().min(1).max(200),
  contextId: z.string().min(1).max(200),
  mode: ContextShareMode,
  snapshotId: z.string().min(1).max(200).optional(),
  snapshotAt: z.iso.datetime().optional(),
  targetType: ContextShareTargetType,
  targetId: z.string().min(1).max(300),
  permissions: z.array(z.enum(["search", "read"])).default(["search", "read"]),
  canReshare: z.boolean().default(false),
  grantedBy: z.string().min(1).max(200),
  expiresAt: z.iso.datetime().optional(),
  revokedAt: z.iso.datetime().optional(),
  createdAt: z.iso.datetime(),
});
export type ContextShareRecord = z.infer<typeof ContextShareRecord>;

export const SharedViaInfo = z.object({
  shareId: z.string().min(1).max(200),
  mode: ContextShareMode,
  snapshotId: z.string().min(1).max(200).optional(),
  snapshotAt: z.iso.datetime().optional(),
  targetType: ContextShareTargetType,
  targetId: z.string().min(1).max(300),
  grantedBy: z.string().min(1).max(200),
  expiresAt: z.iso.datetime().optional(),
});
export type SharedViaInfo = z.infer<typeof SharedViaInfo>;

export const NamedContextSummary = z.object({
  id: z.string().min(1).max(200),
  level: ContextLevel,
  scopeId: z.string().min(1).max(200),
  spaceId: z.string().min(1).max(200).optional(),
  threadId: z.string().min(1).max(200).optional(),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).default(""),
  isDefault: z.boolean().default(false),
  verified: z.boolean().default(false),
  expiresAt: z.iso.datetime().optional(),
  expired: z.boolean().optional(),
  sensitivity: ContextSensitivity.optional(),
  departmentName: z.string().max(200).optional(),
  rules: z.record(z.string(), z.unknown()).optional(),
  memberCount: z.number().int().nonnegative(),
  shareCount: z.number().int().nonnegative().default(0),
  sharedVia: SharedViaInfo.optional(),
  createdBy: z.string().min(1).max(200),
  updatedAt: z.iso.datetime(),
  archivedAt: z.iso.datetime().optional(),
});
export type NamedContextSummary = z.infer<typeof NamedContextSummary>;

export const NamedContextDetail = NamedContextSummary.extend({
  members: z.array(ContextMember),
  shares: z.array(ContextShareRecord).optional(),
  readOnly: z.boolean().default(false),
});
export type NamedContextDetail = z.infer<typeof NamedContextDetail>;

export const ActiveContextChip = z.object({
  kind: z.enum(["thread", "space", "personal", "department", "company", "named"]),
  id: z.string().min(1).max(200),
  label: z.string().min(1).max(200),
  contextId: z.string().min(1).max(200).optional(),
  shareId: z.string().min(1).max(200).optional(),
  mode: ContextShareMode.optional(),
  snapshotAt: z.iso.datetime().optional(),
  memberCount: z.number().int().nonnegative().optional(),
  sourceScope: z.string().min(1).max(200).optional(),
  verified: z.boolean().optional(),
  level: ContextLevel.optional(),
  expiresAt: z.iso.datetime().optional(),
  expired: z.boolean().optional(),
  sensitivity: ContextSensitivity.optional(),
  departmentName: z.string().max(200).optional(),
});
export type ActiveContextChip = z.infer<typeof ActiveContextChip>;

export const ActiveContextsResponse = z.object({
  items: z.array(ActiveContextChip),
  hasDepartmentContext: z.boolean().default(false),
  hasCompanyContext: z.boolean().default(false),
});
export type ActiveContextsResponse = z.infer<typeof ActiveContextsResponse>;

export const ContextsListing = z.object({
  type: z.literal("contexts.listing"),
  requestId,
  contexts: z.array(NamedContextSummary),
});
export type ContextsListing = z.infer<typeof ContextsListing>;

export const ContextsActiveResult = z.object({
  type: z.literal("contexts.active.result"),
  requestId,
  items: z.array(ActiveContextChip),
  hasDepartmentContext: z.boolean().default(false),
  hasCompanyContext: z.boolean().default(false),
});
export type ContextsActiveResult = z.infer<typeof ContextsActiveResult>;

export const ContextsDetail = z.object({
  type: z.literal("contexts.detail"),
  requestId,
  context: NamedContextDetail,
});
export type ContextsDetail = z.infer<typeof ContextsDetail>;

export const ContextsCreated = z.object({
  type: z.literal("contexts.created"),
  requestId,
  context: NamedContextDetail,
});
export type ContextsCreated = z.infer<typeof ContextsCreated>;

export const ContextsUpdated = z.object({
  type: z.literal("contexts.updated"),
  requestId,
  context: NamedContextSummary,
});
export type ContextsUpdated = z.infer<typeof ContextsUpdated>;

export const ContextsMembersUpdated = z.object({
  type: z.literal("contexts.members.updated"),
  requestId,
  contextId: z.string().min(1).max(200),
  members: z.array(ContextMember),
});
export type ContextsMembersUpdated = z.infer<typeof ContextsMembersUpdated>;

export const ContextsShared = z.object({
  type: z.literal("contexts.shared"),
  requestId,
  share: ContextShareRecord,
});
export type ContextsShared = z.infer<typeof ContextsShared>;

export const ContextsShareRevoked = z.object({
  type: z.literal("contexts.share.revoked"),
  requestId,
  contextId: z.string().min(1).max(200),
  shareId: z.string().min(1).max(200),
});
export type ContextsShareRevoked = z.infer<typeof ContextsShareRevoked>;

/** Push event from gateway notifying real-time indexing status changes for a file. */
export const ContextIndexingEvent = z.object({
  type: z.literal("context.indexing"),
  spaceId: ContextSpaceId.optional(),
  path: z.string().min(1).max(1024),
  status: IndexStatus,
  error: z.string().max(500).optional(),
});
export type ContextIndexingEvent = z.infer<typeof ContextIndexingEvent>;

/** Canonical map key for indexing status tracking by scope + file path. */
export const contextIndexKey = (path: string, spaceId?: string): string => `${spaceId ?? "personal"}:${path}`;

/** Whether a context or citation has passed its expiration timestamp (computes from `expiresAt` when `expired` is omitted). */
export function isContextExpired(
  expiresAt?: string,
  explicitExpired?: boolean,
  nowMs: number = Date.now(),
): boolean {
  if (explicitExpired === true) return true;
  if (!expiresAt) return false;
  const parsed = Date.parse(expiresAt);
  return Number.isFinite(parsed) && parsed <= nowMs;
}

export const isPdfPath = (path: string): boolean => /\.pdf$/i.test(path);

export const isImagePath = (path: string): boolean => /\.(png|jpe?g|webp|gif|bmp)$/i.test(path);

export const isTabularPath = (path: string): boolean => /\.(xlsx|csv|tsv)$/i.test(path);

// --- Stage 4: Tabular File Preview (`context.table` -> `context.table.result`) ----------------

export const TabularFormat = z.enum(["xlsx", "csv", "tsv"]);
export type TabularFormat = z.infer<typeof TabularFormat>;

export const TabularCellValue = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type TabularCellValue = z.infer<typeof TabularCellValue>;

export const TabularRow = z.record(z.string(), TabularCellValue);
export type TabularRow = z.infer<typeof TabularRow>;

export const TablePreviewSheet = z.object({
  name: z.string().min(1).max(200),
  columns: z.array(z.string().max(300)).max(500),
  rows: z.array(TabularRow).max(500),
  totalRows: z.number().int().nonnegative(),
  truncated: z.boolean().default(false),
});
export type TablePreviewSheet = z.infer<typeof TablePreviewSheet>;

export const ContextTableResult = z.object({
  type: z.literal("context.table.result"),
  requestId,
  path: z.string().min(1).max(1024),
  format: TabularFormat,
  sheets: z.array(TablePreviewSheet).max(50),
  verified: z.boolean().optional(),
  expiresAt: z.iso.datetime().optional(),
  sensitivity: ContextSensitivity.optional(),
});
export type ContextTableResult = z.infer<typeof ContextTableResult>;
export type ContextTableResponse = Omit<ContextTableResult, "type" | "requestId">;
