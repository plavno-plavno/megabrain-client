import { z } from "zod";

// This snapshot is private to a session. It has no conversation cursor.
export const InboxItem = z.object({
  requestId:z.string().min(1), tool:z.string(), runId:z.string(), initiatedBy:z.string().min(1),
  args:z.record(z.string(),z.unknown()), scope:z.enum(["call","session"]),
  reason:z.enum(["policy","local_read","untrusted_context"]).optional(),
  agent:z.object({id:z.string(),version:z.number()}).optional(),
  spaceId:z.string().optional(), threadId:z.string().optional(),
  spaceTitle:z.string().optional(), threadTitle:z.string().optional(),
  at:z.string(), expiresAt:z.string().optional(),
  outcome:z.enum(["approved","rejected","withdrawn","expired"]).optional(),
});
export type InboxItem=z.infer<typeof InboxItem>;
export const ApprovalInbox=z.object({type:z.literal("approval.inbox"),items:z.array(InboxItem)});
