import {messageMeta,InteractionResult} from "./interactions.js";
/**
 * User conversations in the client (spec `conversation`, "Past Conversations"). Gateway `conversations.*`
 * messages are defined here rather than imported from `@megabrain/contracts`, so the client works even with contract releases that lack them.
 */
import { z } from "zod";
import { CitationsList } from "./context.js";
import { MessageAuthor, SpaceId, ThreadId } from "./spaces.js";

const requestId = z.string().min(1).max(200);
const conversationId = z.string().min(1).max(100);

export const ShownMessage = z.object({
  ...messageMeta,
  role: z.enum(["user", "assistant"]),
  id: z.string().min(1).max(200),
  text: z.string().max(200_000),
  attachments: z.array(z.string().max(1024)).max(10).optional(),
  spaceId: SpaceId.optional(),
  threadId: ThreadId.optional(),
  runId: z.string().min(1).max(200).optional(),
  author: MessageAuthor.optional(),
  citations: CitationsList.optional(),
  ts: z.string().max(40).optional(),
});
export type ShownMessage = z.infer<typeof ShownMessage>;

export const ConversationSummary = z.object({
  id: conversationId,
  title: z.string().max(200),
  updatedAt: z.string().max(40),
  messageCount: z.number().int().nonnegative(),
});
export type ConversationSummary = z.infer<typeof ConversationSummary>;

export const ConversationsReply = z.discriminatedUnion("type", [
  InteractionResult,
  z.object({ type: z.literal("conversations.listing"), requestId, currentId: conversationId, conversations: z.array(ConversationSummary).max(500) }),
  z.object({ type: z.literal("conversations.transcript"), requestId, conversationId, messages: z.array(ShownMessage).max(1000) }),
  z.object({ type: z.literal("conversations.switched"), requestId, conversationId, messages: z.array(ShownMessage).max(1000) }),
]);
export type ConversationsReply = z.infer<typeof ConversationsReply>;

/** Stream event: harness switched the active conversation (from this or another device). */
export const ConversationSwitched = z.object({ type: z.literal("conversation.switched"), cursor: z.string().max(100), conversationId });

/** Conversation list for the UI. */
export interface ConversationList {
  readonly currentId: string;
  readonly conversations: readonly ConversationSummary[];
}
