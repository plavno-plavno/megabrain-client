import { z } from "zod";

export const TaskRouting = z.strictObject({
  ownership: z.enum(["personal", "space"]),
  destination: z.enum(["owner", "thread"]),
  notifications: z.enum(["profile", "in_app", "attention_only", "email"]),
});
export const TaskCommand = z
  .strictObject({
    id: z.string().min(1).max(200),
    revision: z.number().int().positive(),
    command: z.enum(["pause", "resume", "cancel", "delete", "restart", "approve", "reschedule"]),
    everyMinutes: z.number().int().min(5).max(43200).optional(),
  })
  .refine((c) => (c.command === "reschedule") === (c.everyMinutes !== undefined));
export type TaskCommand = z.infer<typeof TaskCommand>;
const taskSteps = z
  .array(
    z.object({
      kind: z.enum(["read", "analyze"]),
      name: z.string(),
      version: z.number().optional(),
      status: z.enum(["completed", "failed", "skipped"]),
      durationMs: z.number().optional(),
      tokens: z.number().optional(),
    }),
  )
  .max(4)
  .optional();
export const RecurringTask = z.object({
  steps: taskSteps,
  id: z.string(),
  revision: z.number(),
  title: z.string(),
  agentId: z.string(),
  executorVersion: z.number().optional(),
  routing: TaskRouting.optional(),
  threadId: z.string().optional(),
  access: z.enum(["view", "supervise"]).optional(),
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
    expression: z.string().optional(),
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
  history: z.array(
    z.object({
      steps: taskSteps,
      at: z.number(),
      everyMinutes: z.number().optional(),
      check: z.number(),
      status: z.string(),
      tokens: z.number(),
      fault: z.string().optional(),
    }),
  ),
});
export type RecurringTask = z.infer<typeof RecurringTask>;
