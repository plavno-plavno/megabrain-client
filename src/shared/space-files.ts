/**
 * Файлы пространства в клиенте (спека `conversation`, «Файлы и вложения»). Сообщения `files.*` шлюза описаны
 * здесь, а не берутся из `@megabrain/contracts`: клиент работает и с выпуском контрактов, где их ещё нет.
 * Поля `artifact` в `tool.finished` и `attachments` в снимке схема старого выпуска отбрасывает — их возвращает
 * `withExtensions` из исходного сообщения, проверив по схеме.
 */
import { z } from "zod";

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
  z.object({ type: z.literal("files.download.ready"), requestId, url: z.string().url().max(4096), expiresAt: z.string().max(40) }),
  z.object({ type: z.literal("files.deleted"), requestId, path: z.string().max(1024) }),
]);
export type FilesReply = z.infer<typeof FilesReply>;

export const Artifact = z.object({ path: z.string().min(1).max(1024), title: z.string().max(500), mediaType: z.string().max(200) });
export type Artifact = z.infer<typeof Artifact>;

const Attachments = z.array(z.string().min(1).max(1024)).max(10);

/** Разделы пространства, которые видит пользователь. */
export const USER_SECTIONS = ["inbox/", "docs/", "artifacts/"] as const;
export type UserSection = (typeof USER_SECTIONS)[number];

/** Имя файла из пути пространства. */
export const fileName = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

/**
 * Возвращает в разобранное сообщение поля расширения из исходного: `artifact` у `tool.finished`,
 * `attachments` у реплик пользователя в снимке. Поле вне схемы не переносится.
 */
export function withExtensions<T extends { type: string }>(parsed: T, raw: unknown): T {
  const r = raw as { artifact?: unknown; messages?: unknown } | null;
  if (!r) return parsed;
  if (parsed.type === "tool.finished") {
    const a = Artifact.safeParse(r.artifact);
    return a.success ? { ...parsed, artifact: a.data } : parsed;
  }
  if (parsed.type === "stream.snapshot" && Array.isArray(r.messages)) {
    const byId = new Map<string, string[]>();
    for (const m of r.messages as { id?: unknown; attachments?: unknown }[]) {
      const a = Attachments.safeParse(m?.attachments);
      if (a.success && typeof m.id === "string") byId.set(m.id, a.data);
    }
    if (byId.size === 0) return parsed;
    const p = parsed as unknown as { messages: { id: string }[] };
    return { ...parsed, messages: p.messages.map((m) => (byId.has(m.id) ? { ...m, attachments: byId.get(m.id) } : m)) };
  }
  return parsed;
}
