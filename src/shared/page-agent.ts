import { z } from "zod";
import { MessageAuthor, SpaceId, ThreadId } from "./spaces";

/** Maximum HTML page size supported by the isolated preview sandbox (10 MB). */
export const PAGE_PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
/** Maximum verification report (.report.json) size (2 MB). */
export const PAGE_REPORT_MAX_BYTES = 2 * 1024 * 1024;
/** Maximum progress thumbnail image size (512 KB). */
export const PAGE_THUMBNAIL_MAX_BYTES = 512 * 1024;
/** Maximum non-artifact HTML size editable in CodeMirror (2 MB). */
export const PAGE_EDITABLE_MAX_BYTES = 2 * 1024 * 1024;

/** Space path restricted to user-visible sections without `.` or `..` traversal. */
export const SpacePath = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^(inbox|docs|artifacts)\//)
  .refine((p) => !p.split("/").some((s) => s === ".." || s === "."));

const HTML_EXT_RE = /\.html?$/i;

/** Whether a space path points to an HTML page (`.html` or `.htm`). */
export const isHtmlPath = (path: string): boolean => HTML_EXT_RE.test(path);

/** Identifier of an active isolated HTML preview slot (`agent-page://<previewId>`). */
export const PagePreviewId = z.string().regex(/^[a-z0-9-]{1,63}$/);

export const PagePreviewBounds = z
  .object({
    // Physical rightward offset while the stable-width preview slides.
    slideX: z.number().finite().min(0).max(32_768).optional(),
    x: z.number().finite().min(0).max(32_768),
    y: z.number().finite().min(0).max(32_768),
    width: z.number().finite().min(0).max(32_768),
    height: z.number().finite().min(0).max(32_768),
  })
  .strict();
export type PagePreviewBounds = z.infer<typeof PagePreviewBounds>;

export const ArtifactPageStatus = z.enum(["passed", "passed_with_warnings", "best_effort"]);
export type ArtifactPageStatus = z.infer<typeof ArtifactPageStatus>;

export const ArtifactPageMeta = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/i),
  status: ArtifactPageStatus,
  electron: z.string().min(1).max(64),
  reportPath: SpacePath.optional(),
  revisionOf: SpacePath.optional(),
  kind: z.string().min(1).max(64).optional(),
});
export type ArtifactPageMeta = z.infer<typeof ArtifactPageMeta>;

/** Six visible generation phases in `PageProgressCard`. */
export const PAGE_PROGRESS_STEPS = ["analyze", "plan", "generate", "behavior", "check", "visual"] as const;
export type PageProgressStep = (typeof PAGE_PROGRESS_STEPS)[number];

export const PAGE_PROGRESS_STEP_LABELS: Readonly<Record<PageProgressStep, string>> = {
  analyze: "Анализ",
  plan: "План",
  generate: "Сборка",
  behavior: "Тесты",
  check: "Проверка",
  visual: "Дизайн",
};

export const PAGE_STATUS_LABELS: Readonly<Record<ArtifactPageStatus, string>> = {
  passed: "Проверено",
  passed_with_warnings: "С замечаниями",
  best_effort: "Черновой результат",
};

export const PAGE_KIND_LABELS: Readonly<Record<string, string>> = {
  presentation: "Презентация",
  dashboard: "Дашборд",
  diagram: "Диаграмма",
  report: "Отчёт",
  comparison: "Сравнение",
  "comparison-matrix": "Сравнение",
  timeline: "Таймлайн",
};

/** Russian translation key for an HTML artifact kind. */
export function pageKindLabel(kind: string | undefined): string {
  if (!kind) return "Страница";
  return PAGE_KIND_LABELS[kind.toLowerCase()] ?? "Страница";
}

export const PageProgressPhase = z.enum(["analyze", "plan", "generate", "behavior", "check", "visual", "snapshot", "done", "failed"]);
export type PageProgressPhase = z.infer<typeof PageProgressPhase>;

export const PageProgressChecks = z.object({
  errors: z.number().int().nonnegative(),
  warnings: z.number().int().nonnegative(),
});
export type PageProgressChecks = z.infer<typeof PageProgressChecks>;

export const PageProgressReview = z.object({
  overall: z.number().min(0).max(5),
  pass: z.boolean(),
});
export type PageProgressReview = z.infer<typeof PageProgressReview>;

export const PageProgressThumbnail = z.union([z.string().min(1).max(750_000), z.object({ path: SpacePath })]);

export const PageProgressEvent = z.object({
  type: z.literal("page.progress"),
  cursor: z.string().min(1).max(200).optional(),
  runId: z.string().min(1).max(200),
  parentRunId: z.string().min(1).max(200),
  phase: PageProgressPhase,
  iteration: z.number().int().nonnegative(),
  maxIterations: z.number().int().positive(),
  message: z.string().max(4000).optional(),
  checks: PageProgressChecks.optional(),
  plan: z.object({ title: z.string().max(300), sections: z.array(z.string().max(300)).max(50) }).optional(),
  behavior: z.object({ passed: z.number().int().nonnegative(), total: z.number().int().positive() }).optional(),
  review: PageProgressReview.optional(),
  thumbnail: PageProgressThumbnail.optional(),
  streamKey: z.string().min(1).max(300).optional(),
  spaceId: SpaceId.optional(),
  threadId: ThreadId.optional(),
  author: MessageAuthor.optional(),
});
export type PageProgressEvent = z.infer<typeof PageProgressEvent>;

const RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;

/** Validates a safe raster `data:` URI (PNG/JPEG/WebP only, never SVG, decoded size <= 512 KB). */
export function isSafeRasterDataUri(uri: string): boolean {
  const m = RASTER_DATA_URI_RE.exec(uri);
  if (!m?.[2]) return false;
  const b64 = m[2];
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  const approxBytes = Math.floor((b64.length * 3) / 4) - padding;
  return approxBytes > 0 && approxBytes <= PAGE_THUMBNAIL_MAX_BYTES;
}

const ReportCheckIssue = z.union([
  z.string().max(2000),
  z.object({
    id: z.string().max(200).optional(),
    severity: z.string().max(64).optional(),
    impact: z.string().max(64).optional(),
    rule: z.string().max(200).optional(),
    message: z.string().max(2000).optional(),
    description: z.string().max(2000).optional(),
    help: z.string().max(2000).optional(),
    detail: z.string().max(2000).optional(),
    nodes: z.number().int().nonnegative().optional(),
  }),
]);

const ReportViewportOrCheck = z.object({
  id: z.string().max(200).optional(),
  name: z.string().max(200).optional(),
  viewport: z.string().max(200).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  pass: z.boolean().optional(),
  ok: z.boolean().optional(),
  status: z.string().max(64).optional(),
  severity: z.string().max(64).optional(),
  errors: z.number().int().nonnegative().optional(),
  warnings: z.number().int().nonnegative().optional(),
  overflow: z.boolean().optional(),
  consoleErrors: z.number().int().nonnegative().optional(),
  pageErrors: z.number().int().nonnegative().optional(),
  axeViolations: z.number().int().nonnegative().optional(),
  detail: z.string().max(2000).optional(),
  message: z.string().max(2000).optional(),
  issues: z.array(ReportCheckIssue).max(200).optional(),
});

const ReportBehaveScenario = z.object({
  name: z.string().max(500),
  pass: z.boolean().optional(),
  ok: z.boolean().optional(),
  status: z.string().max(64).optional(),
  detail: z.string().max(2000).optional(),
  error: z.string().max(2000).optional(),
});

const ReportVisualFinding = z.union([
  z.string().max(2000),
  z.object({
    severity: z.string().max(64).optional(),
    area: z.string().max(200).optional(),
    message: z.string().max(2000).optional(),
    detail: z.string().max(2000).optional(),
  }),
]);

const ReportVisualCriterion = z.object({
  name: z.string().max(200),
  score: z.number().min(0).max(5),
  comment: z.string().max(2000).optional(),
});

/** Protective schema for `.report.json`: strips unknown properties and accepts both `checks.viewports` and `checks.results`. */
export const PageVerificationReport = z
  .object({
    status: ArtifactPageStatus.optional(),
    kind: z.string().max(128).optional(),
    title: z.string().max(500).optional(),
    iterations: z.number().int().nonnegative().optional(),
    maxIterations: z.number().int().positive().optional(),
    electron: z.string().max(64).optional(),
    manifest: z
      .object({
        title: z.string().max(500).optional(),
        kind: z.string().max(128).optional(),
        description: z.string().max(2000).optional(),
        version: z.string().max(64).optional(),
      })
      .optional(),
    build: z
      .object({
        electron: z.string().max(64).optional(),
        sha256: z.string().max(128).optional(),
        bytes: z.number().int().nonnegative().optional(),
        durationMs: z.number().nonnegative().optional(),
        builtAt: z.string().max(64).optional(),
        sandboxVersion: z.string().max(64).optional(),
      })
      .optional(),
    checks: z
      .object({
        pass: z.boolean().optional(),
        errors: z.number().int().nonnegative().optional(),
        warnings: z.number().int().nonnegative().optional(),
        axe: z
          .object({
            violations: z.number().int().nonnegative().optional(),
            passes: z.number().int().nonnegative().optional(),
            incomplete: z.number().int().nonnegative().optional(),
            issues: z.array(ReportCheckIssue).max(200).optional(),
          })
          .optional(),
        viewports: z.array(ReportViewportOrCheck).max(100).optional(),
        results: z.array(ReportViewportOrCheck).max(200).optional(),
      })
      .optional(),
    behave: z
      .object({
        pass: z.boolean().optional(),
        passed: z.number().int().nonnegative().optional(),
        failed: z.number().int().nonnegative().optional(),
        total: z.number().int().nonnegative().optional(),
        scenarios: z.array(ReportBehaveScenario).max(200).optional(),
      })
      .optional(),
    visual: z
      .object({
        overall: z.number().min(0).max(5).optional(),
        pass: z.boolean().optional(),
        summary: z.string().max(4000).optional(),
        scores: z.record(z.string().max(128), z.number().min(0).max(5)).optional(),
        criteria: z.array(ReportVisualCriterion).max(50).optional(),
        findings: z.array(ReportVisualFinding).max(100).optional(),
      })
      .optional(),
  })
  .refine(
    (r) =>
      r.status !== undefined ||
      r.manifest !== undefined ||
      r.build !== undefined ||
      r.checks !== undefined ||
      r.behave !== undefined ||
      r.visual !== undefined ||
      r.iterations !== undefined ||
      r.kind !== undefined,
    { message: "report must contain at least one recognized section" },
  );
export type PageVerificationReport = z.infer<typeof PageVerificationReport>;

export type PagePreviewState = "loading" | "ready" | "hung" | "crashed";

export interface PagePreviewOpenResult {
  readonly previewId: string;
  readonly electronVersion: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface PagePreviewSourceResult {
  readonly text: string;
  readonly bytes: number;
  readonly editable: boolean;
}
