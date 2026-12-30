import { z } from "zod";

const peer = z.string().regex(/^user:[1-9]\d{0,9}$/);
const seq = z.number().int().nonnegative();
export const DirectCommand = z.discriminatedUnion("op", [
  z.object({ op: z.literal("list"), directory: z.boolean() }).strict(),
  z.object({ op: z.literal("history"), peer, before: seq.optional(), after: seq.optional() }).strict(),
  z.object({ op: z.literal("read"), peer, seq }).strict(),
  z.object({ op: z.literal("send"), peer, clientId: z.string().uuid(), text: z.string().trim().min(1).max(8000) }).strict(),
]);
export type DirectCommand = z.infer<typeof DirectCommand>;
const Contact = z.object({
  id: peer,
  name: z.string().nullable(),
  email: z.string().nullable(),
  department: z.string().nullable(),
  avatar: z.string().nullable(),
  seq,
  seen: seq,
  peerSeen: seq,
  at: z.string().nullable(),
  unread: seq,
  first: seq.nullable(),
  latest: seq.nullable(),
  received: z.string().nullable(),
});
const Message = z.object({ seq, mine: z.boolean(), text: z.string(), at: z.string() });
export const DirectList = z.object({ org: z.number(), peers: z.array(Contact) });
export const DirectHistory = z.object({ messages: z.array(Message), more: z.boolean() });
export const DirectAck = z.object({ seq });
export type DirectContact = z.infer<typeof Contact>;
export type DirectMessage = z.infer<typeof Message>;
export type DirectResponse<C extends DirectCommand> = C extends { op: "list" }
  ? z.infer<typeof DirectList>
  : C extends { op: "history" }
    ? z.infer<typeof DirectHistory>
    : z.infer<typeof DirectAck>;
