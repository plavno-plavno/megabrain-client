/**
 * Shared schemas and types for workspace search (`workspace-search-ui`).
 * Matches the canonical `megabrain-core` gateway wire contract (`search.query` / `search.results`,
 * `search.context` / `search.context.result`). No Node.js or Electron dependencies.
 */
import { z } from "zod";
import { ShownMessage } from "./conversations.js";
import { SpacePath } from "./page-agent.js";
import { SpaceId, SpaceRole, ThreadId } from "./spaces.js";

const requestId = z.string().min(1).max(200);
const conversationId = z.string().min(1).max(100);
const messageId = z.string().min(1).max(200);

export const SearchHitKind = z.enum(["space", "conversation", "personal_message", "thread", "thread_message", "file"]);
export type SearchHitKind = z.infer<typeof SearchHitKind>;

export const SearchScope = z.enum(["personal", "space"]);
export type SearchScope = z.infer<typeof SearchScope>;

export const SearchFileSection = z.enum(["inbox/", "docs/", "artifacts/"]);
export type SearchFileSection = z.infer<typeof SearchFileSection>;

export const SearchHighlightRange = z.object({
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
});
export type SearchHighlightRange = z.infer<typeof SearchHighlightRange>;

export const SearchAuthor = z.object({
  kind: z.enum(["user", "agent"]),
  id: z.string().min(1).max(200),
  name: z.string().max(200).optional(),
});
export type SearchAuthor = z.infer<typeof SearchAuthor>;

export const SearchHit = z.object({
  id: z.string().min(1).max(300),
  kind: SearchHitKind,
  scope: SearchScope,
  spaceId: SpaceId.optional(),
  spaceTitle: z.string().max(200).optional(),
  spaceRole: SpaceRole.optional(),
  conversationId: conversationId.optional(),
  conversationTitle: z.string().max(200).optional(),
  threadId: ThreadId.optional(),
  threadTitle: z.string().max(200).optional(),
  messageId: messageId.optional(),
  seq: z.number().int().positive().optional(),
  filePath: SpacePath.optional(),
  section: SearchFileSection.optional(),
  mediaType: z.string().max(200).optional(),
  reportPath: SpacePath.optional(),
  title: z.string().max(500),
  snippet: z.string().max(1000),
  titleHighlights: z.array(SearchHighlightRange).max(100),
  snippetHighlights: z.array(SearchHighlightRange).max(100),
  author: SearchAuthor.optional(),
  updatedAt: z.string().max(40),
  score: z.number().finite(),
});
export type SearchHit = z.infer<typeof SearchHit>;

export const SearchTotalByCategory = z.object({
  spaces: z.number().int().nonnegative(),
  chats: z.number().int().nonnegative(),
  threads: z.number().int().nonnegative(),
  files: z.number().int().nonnegative(),
});
export type SearchTotalByCategory = z.infer<typeof SearchTotalByCategory>;

export const SearchQueryInput = z
  .object({
    query: z.string().max(200).trim().min(1).max(200),
    types: z.array(SearchHitKind).min(1).max(6).optional(),
    spaceId: SpaceId.optional(),
    limit: z.number().int().min(1).max(50).optional(),
    offset: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();
export type SearchQueryInput = z.infer<typeof SearchQueryInput>;

export const SearchQueryFrame = SearchQueryInput.extend({
  type: z.literal("search.query"),
  requestId,
}).strict();
export type SearchQueryFrame = z.infer<typeof SearchQueryFrame>;

export const SearchResultsReply = z.object({
  type: z.literal("search.results"),
  requestId,
  query: z.string().max(200),
  totalByCategory: SearchTotalByCategory,
  hits: z.array(SearchHit).max(50),
  hasMore: z.boolean(),
});
export type SearchResultsReply = z.infer<typeof SearchResultsReply>;
export type SearchResults = Omit<SearchResultsReply, "type" | "requestId">;

export const SearchContextMessage = ShownMessage.extend({
  seq: z.number().int().positive().optional(),
});
export type SearchContextMessage = z.infer<typeof SearchContextMessage>;

const SearchContextBase = z
  .object({
    scope: SearchScope,
    spaceId: SpaceId.optional(),
    conversationId: conversationId.optional(),
    threadId: ThreadId.optional(),
    messageId,
    seq: z.number().int().positive().optional(),
    radius: z.number().int().min(1).max(100).optional(),
  })
  .strict();

function refineSearchContextScope(val: z.infer<typeof SearchContextBase>, ctx: z.RefinementCtx): void {
  if (val.scope === "space") {
    if (!val.spaceId) {
      ctx.addIssue({ code: "custom", path: ["spaceId"], message: "spaceId is required when scope is space" });
    }
    if (!val.threadId) {
      ctx.addIssue({ code: "custom", path: ["threadId"], message: "threadId is required when scope is space" });
    }
    if (val.conversationId !== undefined) {
      ctx.addIssue({ code: "custom", path: ["conversationId"], message: "conversationId is not allowed when scope is space" });
    }
    return;
  }
  if (!val.conversationId) {
    ctx.addIssue({ code: "custom", path: ["conversationId"], message: "conversationId is required when scope is personal" });
  }
  if (val.spaceId !== undefined) {
    ctx.addIssue({ code: "custom", path: ["spaceId"], message: "spaceId is not allowed when scope is personal" });
  }
  if (val.threadId !== undefined) {
    ctx.addIssue({ code: "custom", path: ["threadId"], message: "threadId is not allowed when scope is personal" });
  }
}

export const SearchContextInput = SearchContextBase.superRefine(refineSearchContextScope);
export type SearchContextInput = z.infer<typeof SearchContextInput>;

export const SearchContextFrame = SearchContextBase.extend({
  type: z.literal("search.context"),
  requestId,
})
  .strict()
  .superRefine(refineSearchContextScope);
export type SearchContextFrame = z.infer<typeof SearchContextFrame>;

export const SearchContextReply = z.object({
  type: z.literal("search.context.result"),
  requestId,
  scope: SearchScope,
  spaceId: SpaceId.optional(),
  conversationId: conversationId.optional(),
  threadId: ThreadId.optional(),
  focusMessageId: messageId,
  messages: z.array(SearchContextMessage).max(250),
  hasOlder: z.boolean(),
  hasNewer: z.boolean(),
});
export type SearchContextReply = z.infer<typeof SearchContextReply>;
export type SearchContextResult = Omit<SearchContextReply, "type" | "requestId">;

export function inferSearchFileSection(path: string | undefined): SearchFileSection | undefined {
  if (!path) return undefined;
  if (path.startsWith("inbox/")) return "inbox/";
  if (path.startsWith("docs/")) return "docs/";
  if (path.startsWith("artifacts/")) return "artifacts/";
  return undefined;
}
