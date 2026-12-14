import { z } from "zod";

/**
 * Renewable weighted token quota schemas (shared between main, preload, and renderer).
 * Defined here in parity with `@megabrain/contracts` so the client works cleanly with pinned contract releases.
 */

export const QuotaScope = z.enum(["user", "department", "tenant"]);
export type QuotaScope = z.infer<typeof QuotaScope>;

export const QuotaWindowKind = z.enum(["session", "weekly"]);
export type QuotaWindowKind = z.infer<typeof QuotaWindowKind>;

export const QuotaWindowState = z.object({
  window: QuotaWindowKind,
  limit: z.number().int().nonnegative().nullable(),
  bonus: z.number().int().nonnegative().default(0),
  effectiveLimit: z.number().int().nonnegative().nullable(),
  used: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative().nullable(),
  percent: z.number().min(0).max(100).nullable(),
  windowStart: z.string().nullable(),
  resetsAt: z.string().nullable(),
  exhausted: z.boolean(),
});
export type QuotaWindowState = z.infer<typeof QuotaWindowState>;

export const DepartmentQuotaSummary = z.object({
  departmentId: z.number().int().positive(),
  departmentName: z.string(),
  session: QuotaWindowState,
  weekly: QuotaWindowState,
});
export type DepartmentQuotaSummary = z.infer<typeof DepartmentQuotaSummary>;

export const QuotaExceededDetail = z.object({
  scope: QuotaScope,
  window: QuotaWindowKind,
  limit: z.number().int().nonnegative(),
  used: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
  resetsAt: z.string(),
  departmentName: z.string().optional(),
});
export type QuotaExceededDetail = z.infer<typeof QuotaExceededDetail>;

export const UserQuotaSnapshot = z.object({
  sessionWindowHours: z.number().int().min(1).max(72),
  timezone: z.string().min(1),
  session: QuotaWindowState,
  weekly: QuotaWindowState,
  department: DepartmentQuotaSummary.nullable(),
  tenant: z
    .object({
      session: QuotaWindowState,
      weekly: QuotaWindowState,
    })
    .nullable(),
  blocked: z.boolean(),
  blockedBy: QuotaExceededDetail.nullable(),
});
export type UserQuotaSnapshot = z.infer<typeof UserQuotaSnapshot>;

export const QuotaExceededEvent = z.object({
  type: z.literal("quota.exceeded"),
  cursor: z.string().min(1).max(128),
  runId: z.string().min(1).max(200).optional(),
  quota: QuotaExceededDetail,
  message: z.string().max(1000).optional(),
});
export type QuotaExceededEvent = z.infer<typeof QuotaExceededEvent>;

export const QuotaErrorMessage = z.object({
  type: z.literal("error"),
  code: z.literal("quota_exceeded"),
  message: z.string().max(1000),
  ref: z.string().max(200).optional(),
  quota: QuotaExceededDetail.optional(),
});
export type QuotaErrorMessage = z.infer<typeof QuotaErrorMessage>;

/** Highest fill percentage across all limited windows applicable to the user (`null` if unlimited everywhere). */
export function maxActiveQuotaPercent(snapshot: UserQuotaSnapshot): number | null {
  const candidates: number[] = [];
  const push = (w: QuotaWindowState | undefined) => {
    if (w && w.effectiveLimit !== null && w.percent !== null) candidates.push(w.percent);
  };
  push(snapshot.session);
  push(snapshot.weekly);
  if (snapshot.department) {
    push(snapshot.department.session);
    push(snapshot.department.weekly);
  }
  if (snapshot.tenant) {
    push(snapshot.tenant.session);
    push(snapshot.tenant.weekly);
  }
  if (candidates.length === 0) return null;
  return Math.max(...candidates);
}
