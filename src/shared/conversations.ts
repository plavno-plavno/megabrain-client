/**
 * Диалоги пользователя в клиенте (спека `conversation`, «Прежние диалоги»). Сообщения `conversations.*` шлюза
 * описаны здесь, а не берутся из `@megabrain/contracts`: клиент работает и с выпуском контрактов, где их ещё нет.
 */
import { z } from "zod";
import { MessageAuthor, SpaceId, ThreadId } from "./spaces.js";

const requestId = z.string().min(1).max(200);
const conversationId = z.string().min(1).max(100);

export const ShownMessage = z.object({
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
export type ShownMessage = z.infer<typeof ShownMessage>;

export const ConversationSummary = z.object({
  id: conversationId,
  title: z.string().max(200),
  updatedAt: z.string().max(40),
  messageCount: z.number().int().nonnegative(),
});
export type ConversationSummary = z.infer<typeof ConversationSummary>;

export const ConversationsReply = z.discriminatedUnion("type", [
  z.object({ type: z.literal("conversations.listing"), requestId, currentId: conversationId, conversations: z.array(ConversationSummary).max(500) }),
  z.object({ type: z.literal("conversations.transcript"), requestId, conversationId, messages: z.array(ShownMessage).max(1000) }),
  z.object({ type: z.literal("conversations.switched"), requestId, conversationId, messages: z.array(ShownMessage).max(1000) }),
]);
export type ConversationsReply = z.infer<typeof ConversationsReply>;

/** Событие потока: harness сменил текущий диалог (с этого или другого устройства). */
export const ConversationSwitched = z.object({ type: z.literal("conversation.switched"), cursor: z.string().max(100), conversationId });

/** Список диалогов для интерфейса. */
export interface ConversationList {
  readonly currentId: string;
  readonly conversations: readonly ConversationSummary[];
}
