/**
 * Файлы пространства в клиенте (спека `conversation`, «Файлы и вложения»). Сообщения `files.*` шлюза описаны
 * здесь, а не берутся из `@megabrain/contracts`: клиент работает и с выпуском контрактов, где их ещё нет.
 * Поля `artifact` в `tool.finished` и `attachments` в снимке схема старого выпуска отбрасывает — их возвращает
 * `withExtensions` из исходного сообщения, проверив по схеме.
 */
import { z } from "zod";
import { MessageAuthor, SpaceId, ThreadId } from "./spaces.js";

export const SpaceFile = z.object({
  path: z.string().min(1).max(1024),
  size: z.number().int().nonnegative(),
  mediaType: z.string().max(200),
  createdAt: z.string().max(40),
  author: z.object({ user: z.string(), agent: z.string().optional(), runId: z.string().optional() }),
});
export type SpaceFile = z.infer<typeof SpaceFile>;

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
]);
export type FilesReply = z.infer<typeof FilesReply>;

export const Artifact = z.object({ path: z.string().min(1).max(1024), title: z.string().max(500), mediaType: z.string().max(200) });
export type Artifact = z.infer<typeof Artifact>;

const Attachments = z.array(z.string().min(1).max(1024)).max(10);
const ShortId = z.string().min(1).max(200);
const StreamKeySchema = z.string().min(1).max(300);
const ShortTitle = z.string().min(1).max(200);
const ShortTs = z.string().max(40);

function pickContext(raw: Record<string, unknown>): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  const sk = StreamKeySchema.safeParse(raw.streamKey);
  if (sk.success) extra.streamKey = sk.data;
  const sid = SpaceId.safeParse(raw.spaceId);
  if (sid.success) extra.spaceId = sid.data;
  const tid = ThreadId.safeParse(raw.threadId);
  if (tid.success) extra.threadId = tid.data;
  const rid = ShortId.safeParse(raw.runId);
  if (rid.success) extra.runId = rid.data;
  const au = MessageAuthor.safeParse(raw.author);
  if (au.success) extra.author = au.data;
  const st = ShortTitle.safeParse(raw.spaceTitle);
  if (st.success) extra.spaceTitle = st.data;
  const tt = ShortTitle.safeParse(raw.threadTitle);
  if (tt.success) extra.threadTitle = tt.data;
  const ib = ShortTitle.safeParse(raw.initiatedBy);
  if (ib.success) extra.initiatedBy = ib.data;
  return extra;
}

/** Разделы пространства, которые видит пользователь. */
export const USER_SECTIONS = ["inbox/", "docs/", "artifacts/"] as const;
export type UserSection = (typeof USER_SECTIONS)[number];

/** Имя файла из пути пространства. */
export const fileName = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

/** Текстовые и кодовые форматы для встроенного просмотра/редактирования. */
const TEXT_PREVIEW_EXT = /\.(md|markdown|txt|json|jsonl|ya?ml|xml|html?|css|scss|csv|tsv|log|sql|js|mjs|cjs|ts|tsx|jsx|py|sh|ini|cfg|conf|toml|rtf)$/i;

export const isTextPreviewablePath = (path: string): boolean => TEXT_PREVIEW_EXT.test(path);

/**
 * Возвращает в разобранное сообщение валидные поля расширения из исходного: `artifact` у `tool.finished`,
 * `attachments`/`author`/метаданные пространства в сообщениях потока, согласованиях и снимке.
 * Невалидные поля молча отбрасываются.
 */
export function withExtensions<T extends { type: string }>(parsed: T, raw: unknown): T {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return parsed;
  const extra = pickContext(r);
  let out: Record<string, unknown> = Object.keys(extra).length > 0 ? { ...parsed, ...extra } : parsed;

  if (parsed.type === "tool.finished") {
    const a = Artifact.safeParse(r.artifact);
    if (a.success) out = { ...out, artifact: a.data };
    return out as T;
  }

  if (parsed.type === "stream.snapshot") {
    if (Array.isArray(r.messages)) {
      const msgExt = new Map<string, Record<string, unknown>>();
      for (const m of r.messages as Record<string, unknown>[]) {
        if (!m || typeof m.id !== "string") continue;
        const mExtra: Record<string, unknown> = {};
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
