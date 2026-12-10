/**
 * Общие схемы и типы совместных пространств (collaborative-spaces-ui).
 * Без Node.js и Electron: используются в main, shared и renderer.
 */
import { z } from "zod";

export const SpaceRole = z.enum(["owner", "editor", "viewer"]);
export type SpaceRole = z.infer<typeof SpaceRole>;

export const SpaceId = z.string().regex(/^[a-zA-Z0-9_:-]{1,128}$/);
export const ThreadId = z.string().regex(/^[a-zA-Z0-9_:-]{1,128}$/);
export const Mention = z.string().regex(/^(agent|user):[a-zA-Z0-9_.:-]{1,128}$/);

export const PERSONAL_STREAM_KEY = "personal";

export function spaceStreamKey(spaceId: string, threadId: string): string {
  return `space:${spaceId}:thread:${threadId}`;
}

export function parseSpaceStreamKey(key: string): { spaceId: string; threadId: string } | undefined {
  const local = /^space:([^:]+):thread:([^:]+)$/.exec(key);
  if (local && local[1] && local[2]) return { spaceId: local[1], threadId: local[2] };
  const gw = /^thread\/[^/]+\/([^/]+)\/([^/]+)$/.exec(key);
  if (gw && gw[1] && gw[2]) return { spaceId: gw[1], threadId: gw[2] };
  return undefined;
}

export const MessageAuthor = z.object({
  kind: z.enum(["user", "agent"]),
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  role: SpaceRole.optional(),
  agentVersion: z.number().int().positive().optional(),
});
export type MessageAuthor = z.infer<typeof MessageAuthor>;

export const SpaceSummary = z.object({
  id: SpaceId,
  slug: z.string().min(1).max(200).optional(),
  title: z.string().min(1).max(200),
  description: z.string().max(2000).default(""),
  status: z.enum(["active", "archived"]).default("active"),
  role: SpaceRole,
  unreadCount: z.number().int().nonnegative().default(0),
  activeRunsCount: z.number().int().nonnegative().default(0),
});
export type SpaceSummary = z.infer<typeof SpaceSummary>;

export const SpaceMemberView = z.object({
  userId: z.string().min(1).max(200),
  ref: z.string().min(1).max(200).optional(),
  email: z.string().max(320).optional(),
  name: z.string().max(200),
  active: z.boolean().default(true),
  role: SpaceRole,
  addedBy: z.string().max(200).optional(),
  addedAt: z.string().max(40).optional(),
});
export type SpaceMemberView = z.infer<typeof SpaceMemberView>;

export const SpaceAgentView = z.object({
  agentId: z.string().min(1).max(200),
  title: z.string().max(200),
  status: z.enum(["active", "stopped"]).default("active"),
  currentVersion: z.number().int().positive().nullable().optional(),
});
export type SpaceAgentView = z.infer<typeof SpaceAgentView>;

export const SpaceConnectionView = z.object({
  connectionId: z.string().min(1).max(200),
  title: z.string().max(200),
  kind: z.string().max(100),
  status: z.enum(["open", "closed"]).default("open"),
  requiresApproval: z.boolean().default(true),
  allowedTools: z.array(z.string().max(300)).nullable().optional(),
});
export type SpaceConnectionView = z.infer<typeof SpaceConnectionView>;

export const SpaceRoster = z.object({
  spaceId: SpaceId,
  agents: z.array(SpaceAgentView),
  connections: z.array(SpaceConnectionView),
});
export type SpaceRoster = z.infer<typeof SpaceRoster>;

export const SpaceDetails = z.object({
  id: SpaceId,
  slug: z.string().max(200).optional(),
  title: z.string().min(1).max(200),
  description: z.string().max(2000).default(""),
  status: z.enum(["active", "archived"]).default("active"),
  quotaBytes: z.number().int().positive().optional(),
  role: SpaceRole,
  members: z.array(SpaceMemberView),
  agents: z.array(SpaceAgentView),
  connections: z.array(SpaceConnectionView),
});
export type SpaceDetails = z.infer<typeof SpaceDetails>;

export const ThreadSummary = z.object({
  id: ThreadId,
  spaceId: SpaceId,
  title: z.string().min(1).max(200),
  updatedAt: z.string().max(40),
  messageCount: z.number().int().nonnegative(),
});
export type ThreadSummary = z.infer<typeof ThreadSummary>;

const requestId = z.string().min(1).max(200);

export const ThreadsShownMessage = z.object({
  role: z.enum(["user", "assistant"]),
  id: z.string().min(1).max(200),
  text: z.string().max(200_000),
  attachments: z.array(z.string().max(1024)).max(10).optional(),
  spaceId: SpaceId.optional(),
  threadId: ThreadId.optional(),
  runId: z.string().min(1).max(200).optional(),
  author: MessageAuthor.optional(),
  ts: z.string().max(40).optional(),
});

export const ThreadsReply = z.discriminatedUnion("type", [
  z.object({ type: z.literal("threads.listing"), requestId, spaceId: SpaceId, threads: z.array(ThreadSummary).max(500) }),
  z.object({ type: z.literal("thread.created"), requestId, thread: ThreadSummary }),
  z.object({
    type: z.literal("thread.transcript"),
    requestId,
    spaceId: SpaceId,
    threadId: ThreadId,
    messages: z.array(ThreadsShownMessage).max(1000),
  }),
]);
export type ThreadsReply = z.infer<typeof ThreadsReply>;

export const ArtifactPinnedReply = z.object({
  type: z.literal("artifact.pinned"),
  requestId,
  spaceId: SpaceId,
  artifactId: z.string().min(1).max(200),
  pinned: z.boolean(),
  pinnedBy: z.string().max(200).nullable(),
  pinnedAt: z.string().max(40).nullable(),
  tags: z.array(z.string().max(100)).max(50),
});
export type ArtifactPinnedReply = z.infer<typeof ArtifactPinnedReply>;

export const ThreadMessageEvent = z.object({
  type: z.literal("thread.message"),
  cursor: z.string().max(100),
  messageId: z.string().min(1).max(200),
  spaceId: SpaceId,
  threadId: ThreadId,
  author: MessageAuthor,
  text: z.string().max(200_000),
  attachments: z.array(z.string().max(1024)).max(10).optional(),
  streamKey: z.string().min(1).max(300).optional(),
});
export type ThreadMessageEvent = z.infer<typeof ThreadMessageEvent>;

export const SpaceAccessNotice = z.discriminatedUnion("type", [
  z.object({ type: z.literal("space.member_removed"), spaceId: SpaceId, userId: z.string().min(1).max(200).optional() }),
  z.object({ type: z.literal("space.member_role_changed"), spaceId: SpaceId, userId: z.string().min(1).max(200).optional(), role: SpaceRole }),
  z.object({ type: z.literal("space.archived"), spaceId: SpaceId }),
]);
export type SpaceAccessNotice = z.infer<typeof SpaceAccessNotice>;

export const DirectoryDepartment = z.object({
  id: z.number().int().positive(),
  name: z.string().min(1).max(200),
  parentId: z.number().int().positive().nullable(),
  userCount: z.number().int().nonnegative(),
});
export type DirectoryDepartment = z.infer<typeof DirectoryDepartment>;

export const DirectoryUser = z.object({
  userId: z.string().min(1).max(200),
  numericId: z.number().int().positive(),
  name: z.string().min(1).max(200),
  email: z.string().max(320),
  departmentId: z.number().int().positive().nullable(),
  departmentName: z.string().max(200).nullable(),
});
export type DirectoryUser = z.infer<typeof DirectoryUser>;

export const SpaceDirectory = z.object({
  departments: z.array(DirectoryDepartment),
  users: z.array(DirectoryUser),
});
export type SpaceDirectory = z.infer<typeof SpaceDirectory>;

/** Найти участника пространства по `userId`, `ref` или числовому идентификатору. */
export function resolveSpaceMember(
  members: readonly SpaceMemberView[] | undefined,
  authorId: string | undefined,
): SpaceMemberView | undefined {
  if (!members || !authorId) return undefined;
  const norm = authorId.startsWith("user:") ? authorId : `user:${authorId}`;
  return members.find((m) => m.userId === authorId || m.ref === authorId || `user:${m.userId}` === norm || m.ref === norm);
}

/** Отображаемое имя участника: подменяет технический `user:N` на реальное имя из ростера. */
export function displaySpaceMemberName(
  members: readonly SpaceMemberView[] | undefined,
  authorId: string | undefined,
  rawName: string | undefined,
  fallback = "",
): string {
  const member = resolveSpaceMember(members, authorId);
  const isRawId = !rawName || rawName === authorId || /^user:\d+$/.test(rawName);
  return (isRawId ? member?.name : rawName) ?? rawName ?? fallback;
}
