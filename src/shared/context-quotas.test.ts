import { describe, expect, it } from "vitest";
import {
  ActiveContextChip,
  CitationRef,
  isContextExpired,
  NamedContextSummary,
} from "./context.js";
import { QuotaErrorMessage, QuotaExceededDetail, QuotaExceededEvent, UserQuotaSnapshot } from "./quotas.js";

describe("выравнивание схем context.ts и quotas.ts с @megabrain/contracts", () => {
  it("space-context-ui: Приём цитаты и карточки контекста с пустой строкой departmentName", () => {
    const citation = CitationRef.safeParse({
      index: 1,
      citationId: "cit-empty-dept",
      sourceId: "docs/policy.pdf",
      scope: "dept:7",
      filePath: "docs/policy.pdf",
      title: "Политика",
      snippet: "Текст",
      anchor: { kind: "pdf", page: 1 },
      level: "department",
      departmentName: "",
    });
    expect(citation.success).toBe(true);
    if (citation.success) expect(citation.data.departmentName).toBe("");

    const chip = ActiveContextChip.safeParse({
      kind: "department",
      id: "dept:7",
      label: "Отдел",
      level: "department",
      departmentName: "",
    });
    expect(chip.success).toBe(true);

    const summary = NamedContextSummary.safeParse({
      id: "ctx_dept_7",
      level: "department",
      scopeId: "dept:7",
      name: "Документы отдела",
      departmentName: "",
      memberCount: 2,
      createdBy: "u1",
      updatedAt: "2026-12-17T00:00:00.000Z",
    });
    expect(summary.success).toBe(true);

    // Still enforces max(200) upper bound.
    expect(
      CitationRef.safeParse({
        index: 1,
        citationId: "cit-too-long",
        sourceId: "docs/policy.pdf",
        scope: "dept:7",
        title: "Политика",
        snippet: "Текст",
        anchor: { kind: "pdf", page: 1 },
        departmentName: "x".repeat(201),
      }).success,
    ).toBe(false);
  });

  it("space-context-ui: Строгое выравнивание поля remaining в QuotaExceededDetail", () => {
    const valid = {
      scope: "department" as const,
      window: "weekly" as const,
      limit: 1000,
      used: 1000,
      remaining: 0,
      resetsAt: "2026-12-20T00:00:00.000Z",
      departmentName: "",
    };
    expect(QuotaExceededDetail.safeParse(valid).success).toBe(true);
    expect(
      QuotaExceededEvent.safeParse({
        type: "quota.exceeded",
        cursor: "c-1",
        quota: valid,
      }).success,
    ).toBe(true);
    expect(
      QuotaErrorMessage.safeParse({
        type: "error",
        code: "quota_exceeded",
        message: "limit reached",
        quota: valid,
      }).success,
    ).toBe(true);

    // Non-zero remaining MUST be rejected as a contract violation.
    expect(QuotaExceededDetail.safeParse({ ...valid, remaining: 1 }).success).toBe(false);
    expect(QuotaExceededDetail.safeParse({ ...valid, remaining: 500 }).success).toBe(false);
    expect(
      UserQuotaSnapshot.safeParse({
        sessionWindowHours: 5,
        timezone: "UTC",
        session: {
          window: "session",
          limit: 1000,
          bonus: 0,
          effectiveLimit: 1000,
          used: 1000,
          remaining: 0,
          percent: 100,
          windowStart: "2026-12-17T00:00:00.000Z",
          resetsAt: "2026-12-17T05:00:00.000Z",
          exhausted: true,
        },
        weekly: {
          window: "weekly",
          limit: null,
          bonus: 0,
          effectiveLimit: null,
          used: 1000,
          remaining: null,
          percent: null,
          windowStart: null,
          resetsAt: null,
          exhausted: false,
        },
        department: null,
        tenant: null,
        blocked: true,
        blockedBy: { ...valid, remaining: 10 },
      }).success,
    ).toBe(false);
    // departmentName enforces max(200).
    expect(QuotaExceededDetail.safeParse({ ...valid, departmentName: "d".repeat(201) }).success).toBe(false);
  });

  it("space-context-ui: Определение просроченности NamedContextSummary при отсутствии поля expired", () => {
    const pastIso = "2020-01-01T00:00:00.000Z";
    const futureIso = "2099-01-01T00:00:00.000Z";
    const parsed = NamedContextSummary.safeParse({
      id: "ctx_expired",
      level: "company",
      scopeId: "company:acme",
      name: "Устаревший регламент",
      verified: true,
      expiresAt: pastIso,
      memberCount: 3,
      createdBy: "admin",
      updatedAt: "2025-01-01T00:00:00.000Z",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.expired).toBeUndefined();
      expect(isContextExpired(parsed.data.expiresAt, parsed.data.expired)).toBe(true);
    }
    expect(isContextExpired(futureIso, undefined)).toBe(false);
    expect(isContextExpired(undefined, true)).toBe(true);
  });
});
