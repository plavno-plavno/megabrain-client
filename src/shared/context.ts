/**
 * Shared schemas and types for Space Context citations, anchors, per-page blocks,
 * indexing status events, and approval reasons (`space-context-stage-1`).
 * Mirrors `@megabrain/contracts` so the client works seamlessly across contract releases.
 * No Node.js or Electron dependencies.
 */
import { z } from "zod";

const ContextSpaceId = z.string().regex(/^[a-zA-Z0-9_:-]{1,128}$/);

export const IndexStatus = z.enum(["queued", "indexing", "ready", "failed"]);
export type IndexStatus = z.infer<typeof IndexStatus>;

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
  title: z.string().min(1).max(500),
  sectionPath: z.string().max(500).optional(),
  snippet: z.string().max(1000),
  anchor: ContextAnchor,
  verified: z.boolean().optional(),
});
export type CitationRef = z.infer<typeof CitationRef>;

export const CitationsList = z.array(CitationRef).max(100);

/** Extracted structural block for anchored inline preview (e.g. PDF pages). */
export const ContextBlock = z.object({
  blockIndex: z.number().int().nonnegative(),
  parentId: z.string().min(1).max(200),
  sectionPath: z.string().max(500),
  text: z.string(),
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
});
export type ContextBlocksResult = z.infer<typeof ContextBlocksResult>;
export type ContextBlocksResponse = Omit<ContextBlocksResult, "type" | "requestId">;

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

export const isPdfPath = (path: string): boolean => /\.pdf$/i.test(path);
