import { describe, expect, it } from "vitest";
import {
  ArtifactPageMeta,
  isHtmlPath,
  isSafeRasterDataUri,
  PAGE_PROGRESS_STEPS,
  pageKindLabel,
  PagePreviewBounds,
  PageProgressEvent,
  PageVerificationReport,
} from "./page-agent.js";
import { withExtensions } from "./space-files.js";

const VALID_SHA = "a1b2c3d4".repeat(8);

describe("page-agent schemas & helpers", () => {
  it("распознаёт .html/.htm, метки kind и 6 фаз прогресса", () => {
    expect(isHtmlPath("artifacts/r/deck.html")).toBe(true);
    expect(isHtmlPath("docs/Draft.HTM")).toBe(true);
    expect(isHtmlPath("docs/readme.md")).toBe(false);
    expect(PAGE_PROGRESS_STEPS).toEqual(["analyze", "plan", "generate", "behavior", "check", "visual"]);
    expect(pageKindLabel("presentation")).toBe("Презентация");
    expect(pageKindLabel("dashboard")).toBe("Дашборд");
    expect(pageKindLabel("unknown-kind")).toBe("Страница");
    expect(pageKindLabel(undefined)).toBe("Страница");
  });

  it("валидирует ArtifactPageMeta и PagePreviewBounds", () => {
    expect(
      ArtifactPageMeta.parse({
        sha256: VALID_SHA,
        status: "passed_with_warnings",
        electron: "45.7.0",
        reportPath: "artifacts/page-builder/r1/deck.report.json",
        kind: "presentation",
      }),
    ).toMatchObject({ sha256: VALID_SHA, status: "passed_with_warnings", electron: "45.7.0" });

    expect(ArtifactPageMeta.safeParse({ sha256: "short", status: "passed", electron: "45.7.0" }).success).toBe(false);
    expect(ArtifactPageMeta.safeParse({ sha256: VALID_SHA, status: "unknown", electron: "45.7.0" }).success).toBe(false);
    expect(ArtifactPageMeta.safeParse({ sha256: VALID_SHA, status: "passed", electron: "45.7.0", reportPath: ".derived/x.json" }).success).toBe(false);

    expect(PagePreviewBounds.safeParse({ x: 10, y: 20, width: 600, height: 400 }).success).toBe(true);
    expect(PagePreviewBounds.safeParse({ x: 0, y: 0, width: -1, height: 100 }).success).toBe(false);
    expect(PagePreviewBounds.safeParse({ x: 0, y: 0, width: 100, height: 100, extra: 1 }).success).toBe(false);
  });

  it("валидирует PageProgressEvent со шкалой review.overall 0..5 и отклоняет некорректные значения", () => {
    const valid = PageProgressEvent.parse({
      type: "page.progress",
      cursor: "100-0",
      runId: "run_page_1",
      parentRunId: "run_parent_1",
      phase: "check",
      iteration: 2,
      maxIterations: 3,
      message: "Проверка контраста",
      checks: { errors: 1, warnings: 2 },
      review: { overall: 4.5, pass: true },
      thumbnail: { path: "artifacts/page-builder/run_page_1/thumb.png" },
      spaceId: "spc_1",
      threadId: "thr_1",
      streamKey: "space:spc_1:thread:thr_1",
    });
    expect(valid.review?.overall).toBe(4.5);

    expect(
      PageProgressEvent.safeParse({
        type: "page.progress",
        runId: "r1",
        parentRunId: "p1",
        phase: "unknown_phase",
        iteration: 1,
        maxIterations: 3,
      }).success,
    ).toBe(false);
    expect(
      PageProgressEvent.safeParse({
        type: "page.progress",
        runId: "r1",
        parentRunId: "p1",
        phase: "visual",
        iteration: 1,
        maxIterations: 3,
        review: { overall: 5.5, pass: true },
      }).success,
    ).toBe(false);
  });

  it("проверяет безопасные растровые data: URI и отклоняет SVG и внешние URL", () => {
    const pngUri = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64")}`;
    const webpUri = `data:image/webp;base64,${Buffer.from("RIFF1234WEBP").toString("base64")}`;
    const svgUri = `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`;
    expect(isSafeRasterDataUri(pngUri)).toBe(true);
    expect(isSafeRasterDataUri(webpUri)).toBe(true);
    expect(isSafeRasterDataUri(svgUri)).toBe(false);
    expect(isSafeRasterDataUri("https://example.com/thumb.png")).toBe(false);
    expect(isSafeRasterDataUri("javascript:alert(1)")).toBe(false);
  });

  it("валидирует .report.json с checks.viewports и checks.results и отбрасывает неизвестные поля", () => {
    const withViewports = PageVerificationReport.parse({
      status: "passed",
      kind: "presentation",
      iterations: 2,
      maxIterations: 3,
      manifest: { title: "Q4 Deck", kind: "presentation" },
      build: { electron: "45.7.0", bytes: 42_000, sha256: VALID_SHA },
      checks: {
        errors: 0,
        warnings: 1,
        axe: { violations: 0, passes: 24 },
        viewports: [{ name: "desktop", width: 1280, height: 720, pass: true, warnings: 1 }],
      },
      behave: { pass: true, passed: 2, failed: 0, scenarios: [{ name: "Slide next", pass: true }] },
      visual: { overall: 4.6, pass: true, findings: ["Отличный контраст"] },
      unknownField: "<script>alert(1)</script>",
    });
    expect(withViewports.checks?.viewports).toHaveLength(1);
    expect("unknownField" in withViewports).toBe(false);

    const withResults = PageVerificationReport.parse({
      status: "passed_with_warnings",
      checks: {
        errors: 0,
        warnings: 2,
        results: [{ id: "overflow", name: "No horizontal overflow", pass: true }],
      },
    });
    expect(withResults.checks?.results).toHaveLength(1);

    expect(PageVerificationReport.safeParse({}).success).toBe(false);
    expect(PageVerificationReport.safeParse({ bogus: true }).success).toBe(false);
  });

  it("page-generation-progress: Сохранение валидных метаданных page из tool.finished", () => {
    const pageMeta = {
      sha256: VALID_SHA,
      status: "passed_with_warnings" as const,
      electron: "45.7.0",
      reportPath: "artifacts/page-builder/r1/deck.report.json",
      kind: "presentation",
    };
    const msg = withExtensions(
      { type: "tool.finished", cursor: "c1", toolCallId: "tc1", tool: "page.create@1", outcome: "ok" as const },
      {
        artifact: {
          path: "artifacts/page-builder/r1/deck.html",
          title: "Презентация Q4",
          mediaType: "text/html",
          page: pageMeta,
        },
      },
    ) as { artifact?: { path: string; title: string; mediaType: string; page?: unknown } };

    expect(msg.artifact).toEqual({
      path: "artifacts/page-builder/r1/deck.html",
      title: "Презентация Q4",
      mediaType: "text/html",
      page: pageMeta,
    });
  });

  it("page-generation-progress: Сохранение карточки артефакта при отсутствии или невалидности поля page", () => {
    const plain = withExtensions(
      { type: "tool.finished", cursor: "c1", toolCallId: "tc1", tool: "space.save_artifact@1", outcome: "ok" as const },
      { artifact: { path: "artifacts/r1/summary.md", title: "Сводка", mediaType: "text/markdown" } },
    ) as { artifact?: Record<string, unknown> };
    expect(plain.artifact).toEqual({ path: "artifacts/r1/summary.md", title: "Сводка", mediaType: "text/markdown" });

    const brokenPage = withExtensions(
      { type: "tool.finished", cursor: "c2", toolCallId: "tc2", tool: "page.create@1", outcome: "ok" as const },
      {
        artifact: {
          path: "artifacts/page-builder/r1/deck.html",
          title: "Презентация Q4",
          mediaType: "text/html",
          page: { sha256: "not-a-sha", status: "bogus", electron: "" },
        },
      },
    ) as { artifact?: Record<string, unknown> };
    expect(brokenPage.artifact).toEqual({
      path: "artifacts/page-builder/r1/deck.html",
      title: "Презентация Q4",
      mediaType: "text/html",
    });
    expect(brokenPage.artifact?.page).toBeUndefined();
  });
});
