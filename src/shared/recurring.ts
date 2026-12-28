import { z } from "zod";

export const TaskCommand = z.strictObject({
  id: z.string().min(1).max(200),
  revision: z.number().int().positive(),
  command: z.enum(["pause", "resume", "cancel", "restart", "approve"]),
});
export type TaskCommand = z.infer<typeof TaskCommand>;
export const RecurringTask = z.object({
  id: z.string(),
  revision: z.number(),
  title: z.string(),
  agentId: z.string(),
  status: z.string(),
  context: z.string(),
  contextId: z.string().optional(),
  spaceId: z.string().optional(),
  aggregate: z.string().optional(),
  predicate: z.string().optional(),
  mode: z.string(),
  action: z.string(),
  source: z.object({ name: z.string(), object: z.string() }).optional(),
  trigger: z.object({
    kind: z.string(),
    at: z.string().optional(),
    hour: z.number().optional(),
    minute: z.number().optional(),
    timeZone: z.string().optional(),
    everyMinutes: z.number().optional(),
    fallbackMinutes: z.number().optional(),
  }),
  nextAt: z.number().optional(),
  lastAt: z.number().optional(),
  expiresAt: z.string(),
  stale: z.boolean(),
  fault: z.string().optional(),
  approval: z.object({ value: z.string(), destination: z.string() }).optional(),
  checks: z.number(),
  matches: z.number(),
  skipped: z.number(),
  calls: z.number(),
  maxCalls: z.number(),
  tokens: z.number(),
  history: z.array(z.object({ at: z.number(), check: z.number(), status: z.string(), tokens: z.number(), fault: z.string().optional() })),
});
export type RecurringTask = z.infer<typeof RecurringTask>;
