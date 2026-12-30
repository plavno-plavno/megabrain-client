import { z } from "zod";

// This snapshot is private to a session. It has no conversation cursor.
export const InboxItem = z.object({
  requestId: z.string().min(1),
  tool: z.string(),
  runId: z.string(),
  initiatedBy: z.string().min(1),
  args: z.record(z.string(), z.unknown()),
  scope: z.enum(["call", "session"]),
  reason: z.enum(["policy", "local_read", "untrusted_context"]).optional(),
  agent: z.object({ id: z.string(), version: z.number() }).optional(),
  spaceId: z.string().optional(),
  threadId: z.string().optional(),
  spaceTitle: z.string().optional(),
  threadTitle: z.string().optional(),
  at: z.string(),
  expiresAt: z.string().optional(),
  outcome: z.enum(["approved", "rejected", "withdrawn", "expired"]).optional(),
});
export type InboxItem = z.infer<typeof InboxItem>;
export const ApprovalInbox = z.object({ type: z.literal("approval.inbox"), items: z.array(InboxItem) });

export const InviteProposal = z.object({ spaceId: z.string().min(1).max(200), userId: z.string().regex(/^(user:)?[1-9]\d*$/), role: z.enum(["editor", "viewer"]) }).strict();
export type InviteProposal = z.infer<typeof InviteProposal>;
export const InviteDecision = z.object({ spaceId: z.string().min(1).max(200), requestId: z.string().uuid(), decision: z.enum(["approve", "reject", "withdraw"]) }).strict();
export type InviteDecision = z.infer<typeof InviteDecision>;
export const InviteReview = z.object({
  id: z.string().uuid(),
  spaceId: z.string(),
  title: z.string(),
  role: z.enum(["editor", "viewer"]),
  forMe: z.boolean(),
  requester: z.string(),
  reviewer: z.string(),
  target: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  decidedAt: z.string().nullable(),
  status: z.enum(["pending", "approved", "rejected", "withdrawn", "expired"]),
});
export type InviteReview = z.infer<typeof InviteReview>;
