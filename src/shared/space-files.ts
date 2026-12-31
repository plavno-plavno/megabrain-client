/**
 * Space files in the client (`conversation` spec, "Files and attachments"). Gateway `files.*` messages are defined
 * here rather than imported from `@megabrain/contracts`: the client also supports older contract releases without them.
 * Old-release schemas strip `artifact` in `tool.finished` and `attachments` in snapshots — `withExtensions`
 * restores them from the raw message after schema validation.
 */
import { z } from "zod";
import {
  ActiveContextChip,
  ActiveContextsResponse,
  ApprovalReason,
  CitationRef,
  CitationsList,
  ContextAnchor,
  ContextBlock,
  ContextBlocksResult,
  ContextIndexingEvent,
  ContextLevel,
  ContextSensitivity,
  ContextMember,
  ContextMemberInput,
  ContextMemberRefType,
  ContextsActiveResult,
  ContextsCreated,
  ContextsDetail,
  ContextShareMode,
  ContextShareRecord,
  ContextShareTargetType,
  ContextsListing,
  ContextsMembersUpdated,
  ContextSnapshotMember,
  ContextSnapshotRecord,
  ContextsShared,
  ContextsShareRevoked,
  ContextsUpdated,
  ContextTableResult,
  contextIndexKey,
  IndexStatus,
  isImagePath,
  isPdfPath,
  isTabularPath,
  NamedContextDetail,
  NamedContextSummary,
  SharedViaInfo,
  TablePreviewSheet,
  TabularCellValue,
  TabularFormat,
  TabularRow,
  type ContextBlocksReadOptions,
  type ContextBlocksResponse,
  type ContextTableResponse,
  type PreviewAnchor,
} from "./context.js";
import { ArtifactDocMeta, isDocxPath, Sha256Hex } from "./docx.js";
import { ArtifactPageMeta } from "./page-agent.js";
import {readMeta} from "./interactions";
import { MessageAuthor, SpaceId, ThreadId } from "./spaces.js";

export {
  ActiveContextChip,
  ActiveContextsResponse,
  ApprovalReason,
  CitationRef,
  ContextAnchor,
  ContextBlock,
  ContextBlocksResult,
  ContextIndexingEvent,
  ContextLevel,
  ContextSensitivity,
  ContextMember,
  ContextMemberInput,
  ContextMemberRefType,
  ContextsActiveResult,
  ContextsCreated,
  ContextsDetail,
  ContextShareMode,
  ContextShareRecord,
  ContextShareTargetType,
  ContextsListing,
  ContextsMembersUpdated,
  ContextSnapshotMember,
  ContextSnapshotRecord,
  ContextsShared,
  ContextsShareRevoked,
  ContextsUpdated,
  ContextTableResult,
  contextIndexKey,
  IndexStatus,
  isDocxPath,
  isImagePath,
  isPdfPath,
  isTabularPath,
  NamedContextDetail,
  NamedContextSummary,
  SharedViaInfo,
  TablePreviewSheet,
  TabularCellValue,
  TabularFormat,
  TabularRow,
  type ContextBlocksReadOptions,
  type ContextBlocksResponse,
  type ContextTableResponse,
  type PreviewAnchor,
};

export const SpaceFile = z.object({
  path: z.string().min(1).max(1024),
  size: z.number().int().nonnegative(),
  mediaType: z.string().max(200),
  createdAt: z.string().max(40),
  originThreadId: z.string().min(1).max(200).optional(),
  indexStatus: IndexStatus.optional(),
  sha256: Sha256Hex.optional(),
  author: z.object({ user: z.string(), agent: z.string().optional(), runId: z.string().optional() }),
});
export type SpaceFile = z.infer<typeof SpaceFile>;
export type SpaceFilePreview = { kind: "image"; dataUrl: string } | { kind: "document"; text: string };
export const isExtractableDocument = (path: string): boolean => /\.(pdf|docx|xlsx)$/i.test(path);

const requestId = z.string().min(1).max(200);

export const FilesReply = z.discriminatedUnion("type", [
  z.object({ type: z.literal("files.listing"), requestId, files: z.array(SpaceFile).max(5000) }),
  z.object({
    type: z.literal("files.upload.ready"),
    requestId,
    uploadId: z.string().min(1).max(200),
    url: z.string().url().max(4096),
    targetPath: z.string().max(1024),
    expiresAt: z.string().max(40),
    maxBytes: z.number().int().positive(),
  }),
  z.object({ type: z.literal("files.uploaded"), requestId, file: SpaceFile }),
  z.object({ type: z.literal("files.written"), requestId, file: SpaceFile }),
  z.object({ type: z.literal("files.download.ready"), requestId, url: z.string().url().max(4096), expiresAt: z.string().max(40) }),
  z.object({ type: z.literal("files.deleted"), requestId, path: z.string().max(1024) }),
  ContextBlocksResult,
  ContextTableResult,
  ContextsListing,
  ContextsActiveResult,
  ContextsDetail,
  ContextsCreated,
  ContextsUpdated,
  ContextsMembersUpdated,
  ContextsShared,
  ContextsShareRevoked,
]);
export type FilesReply = z.infer<typeof FilesReply>;

const BaseArtifact = z.object({ path: z.string().min(1).max(1024), title: z.string().max(500), mediaType: z.string().max(200) });
export const Artifact = BaseArtifact.extend({ page: ArtifactPageMeta.optional(), doc: ArtifactDocMeta.optional() });
export type Artifact = z.infer<typeof Artifact>;

export const HistoryCards = z.array(z.object({
  runId: z.string().min(1).max(200), toolCallId: z.string().min(1).max(200), tool: z.string().min(1).max(200),
  artifact: Artifact, author: MessageAuthor.optional(), outcome: z.literal("ok"),
})).max(100);
export type HistoryCards = z.infer<typeof HistoryCards>;

const Attachments = z.array(z.string().min(1).max(1024)).max(10);
const ShortId = z.string().min(1).max(200);
const StreamKeySchema = z.string().min(1).max(300);
const ShortTitle = z.string().min(1).max(200);
const ShortTs = z.string().max(40);

function pickContext(raw: Record<string, unknown>): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (raw.streamKey !== undefined) {
    const sk = StreamKeySchema.safeParse(raw.streamKey);
    if (sk.success) extra.streamKey = sk.data;
  }
  if (raw.spaceId !== undefined) {
    const sid = SpaceId.safeParse(raw.spaceId);
    if (sid.success) extra.spaceId = sid.data;
  }
  if (raw.threadId !== undefined) {
    const tid = ThreadId.safeParse(raw.threadId);
    if (tid.success) extra.threadId = tid.data;
  }
  if (raw.runId !== undefined) {
    const rid = ShortId.safeParse(raw.runId);
    if (rid.success) extra.runId = rid.data;
  }
  if (raw.author !== undefined) {
    const au = MessageAuthor.safeParse(raw.author);
    if (au.success) extra.author = au.data;
  }
  if (raw.spaceTitle !== undefined) {
    const st = ShortTitle.safeParse(raw.spaceTitle);
    if (st.success) extra.spaceTitle = st.data;
  }
  if (raw.threadTitle !== undefined) {
    const tt = ShortTitle.safeParse(raw.threadTitle);
    if (tt.success) extra.threadTitle = tt.data;
  }
  if (raw.initiatedBy !== undefined) {
    const ib = ShortTitle.safeParse(raw.initiatedBy);
    if (ib.success) extra.initiatedBy = ib.data;
  }
  if (raw.reason !== undefined) {
    const rs = ApprovalReason.safeParse(raw.reason);
    if (rs.success) extra.reason = rs.data;
  }
  return extra;
}

/** User-visible space sections. */
export const USER_SECTIONS = ["inbox/", "docs/", "artifacts/"] as const;
export type UserSection = (typeof USER_SECTIONS)[number];

/** Filename extracted from a space path. */
export const fileName = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

/** Text and code formats for inline viewing/editing. */
const TEXT_PREVIEW_EXT = /\.(md|markdown|txt|json|jsonl|ya?ml|xml|html?|css|scss|csv|tsv|log|sql|js|mjs|cjs|ts|tsx|jsx|py|sh|ini|cfg|conf|toml|rtf)$/i;

export const isTextPreviewablePath = (path: string): boolean => TEXT_PREVIEW_EXT.test(path);

/**
 * Restores valid extension fields from the raw message into the parsed one: `artifact` on `tool.finished`,
 * `attachments`/`author`/space metadata in stream messages, approvals, and snapshots.
 * Invalid fields are silently dropped.
 */
export function withExtensions<T extends { type: string }>(parsed: T, raw: unknown): T {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return parsed;

  // Fast path for high-frequency streaming deltas: inspect only routing/author extensions present on the frame.
  if (parsed.type === "assistant.delta") {
    let extra: Record<string, unknown> | undefined;
    if (r.streamKey !== undefined) {
      const sk = StreamKeySchema.safeParse(r.streamKey);
      if (sk.success) (extra ??= {}).streamKey = sk.data;
    }
    if (r.spaceId !== undefined) {
      const sid = SpaceId.safeParse(r.spaceId);
      if (sid.success) (extra ??= {}).spaceId = sid.data;
    }
    if (r.threadId !== undefined) {
      const tid = ThreadId.safeParse(r.threadId);
      if (tid.success) (extra ??= {}).threadId = tid.data;
    }
    if (r.runId !== undefined) {
      const rid = ShortId.safeParse(r.runId);
      if (rid.success) (extra ??= {}).runId = rid.data;
    }
    if (r.author !== undefined) {
      const au = MessageAuthor.safeParse(r.author);
      if (au.success) (extra ??= {}).author = au.data;
    }
    return extra ? ({ ...parsed, ...extra } as T) : parsed;
  }

  const extra = pickContext(r);
  let out: Record<string, unknown> = Object.keys(extra).length > 0 ? { ...parsed, ...extra } : parsed;
  if (typeof r.seq === "number" && Number.isInteger(r.seq) && r.seq > 0) out = { ...out, seq: r.seq };
  if (r.ts !== undefined) {
    const tsVal = ShortTs.safeParse(r.ts);
    if (tsVal.success) out = { ...out, ts: tsVal.data };
  }
  if (typeof r.lastReadSeq === "number" && Number.isInteger(r.lastReadSeq) && r.lastReadSeq >= 0) {
    out = { ...out, lastReadSeq: r.lastReadSeq };
  }
  if (typeof r.otherReadWatermark === "number" && Number.isInteger(r.otherReadWatermark) && r.otherReadWatermark >= 0) {
    out = { ...out, otherReadWatermark: r.otherReadWatermark };
  }

  if (parsed.type === "assistant.message") {
    const cit = CitationsList.safeParse(r.citations);
    if (cit.success && cit.data.length > 0) out = { ...out, citations: cit.data };
    return out as T;
  }

  if (parsed.type === "tool.finished") {
    const rawArtifact = r.artifact;
    if (rawArtifact && typeof rawArtifact === "object") {
      const base = BaseArtifact.safeParse(rawArtifact);
      if (base.success) {
        const rec = rawArtifact as Record<string, unknown>;
        const page = ArtifactPageMeta.safeParse(rec.page);
        const doc = ArtifactDocMeta.safeParse(rec.doc);
        out = {
          ...out,
          artifact: {
            ...base.data,
            ...(page.success ? { page: page.data } : {}),
            ...(doc.success ? { doc: doc.data } : {}),
          },
        };
      }
    }
    return out as T;
  }

  if (parsed.type === "stream.snapshot" || parsed.type === "thread.transcript") {
    if (typeof r.hasOlder === "boolean") {
      const cards = HistoryCards.safeParse(r.artifacts);
      out = { ...out, hasOlder: r.hasOlder, artifacts: cards.success ? cards.data : [] };
    }
    if (Array.isArray(r.tasks) && Array.isArray(out.tasks)) {
      const tasks = new Map<string, Record<string, unknown>>();
      for (const task of r.tasks) {
        if (task && typeof task.taskId === "string") tasks.set(task.taskId, pickContext(task));
      }
      out = { ...out, tasks: out.tasks.map((task) => ({ ...task, ...tasks.get(task.taskId) })) };
    }
    if (Array.isArray(r.messages)) {
      const msgExt = new Map<string, Record<string, unknown>>();
      for (const m of r.messages as Record<string, unknown>[]) {
        if (!m || typeof m.id !== "string") continue;
        const mExtra: Record<string, unknown> = {...readMeta(m)};
        const att = Attachments.safeParse(m.attachments);
        if (att.success) mExtra.attachments = att.data;
        const au = MessageAuthor.safeParse(m.author);
        if (au.success) mExtra.author = au.data;
        const sid = SpaceId.safeParse(m.spaceId);
        if (sid.success) mExtra.spaceId = sid.data;
        const tid = ThreadId.safeParse(m.threadId);
        if (tid.success) mExtra.threadId = tid.data;
        const rid = ShortId.safeParse(m.runId);
        if (rid.success) mExtra.runId = rid.data;
        const ts = ShortTs.safeParse(m.ts);
        if (ts.success) mExtra.ts = ts.data;
        const cit = CitationsList.safeParse(m.citations);
        if (cit.success && cit.data.length > 0) mExtra.citations = cit.data;
        if (typeof m.seq === "number" && Number.isInteger(m.seq) && m.seq > 0) mExtra.seq = m.seq;
        if (Object.keys(mExtra).length > 0) msgExt.set(m.id, mExtra);
      }
      if (msgExt.size > 0) {
        const msgs = (out as { messages: { id: string }[] }).messages;
        out = {
          ...out,
          messages: msgs.map((m) => (msgExt.has(m.id) ? { ...m, ...msgExt.get(m.id) } : m)),
        };
      }
    }
    if (Array.isArray(r.pendingApprovals)) {
      const appExt = new Map<string, Record<string, unknown>>();
      for (const a of r.pendingApprovals as Record<string, unknown>[]) {
        if (!a || typeof a.requestId !== "string") continue;
        const aExtra = pickContext(a);
        if (Object.keys(aExtra).length > 0) appExt.set(a.requestId, aExtra);
      }
      if (appExt.size > 0) {
        const list = (out as { pendingApprovals: { requestId: string }[] }).pendingApprovals;
        out = {
          ...out,
          pendingApprovals: list.map((a) => (appExt.has(a.requestId) ? { ...a, ...appExt.get(a.requestId) } : a)),
        };
      }
    }
  }
  return out as T;
}
