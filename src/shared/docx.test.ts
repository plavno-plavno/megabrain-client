import { describe, expect, it } from "vitest";
import { ArtifactDocMeta, isDocxPath } from "./docx.js";
import { Artifact, SpaceFile, withExtensions } from "./space-files.js";

describe("shared/docx: метаданные Word-артефактов, SpaceFile.sha256 и withExtensions (1.2)", () => {
  it("isDocxPath распознаёт .docx независимо от регистра и отклоняет остальные расширения", () => {
    expect(isDocxPath("docs/report.docx")).toBe(true);
    expect(isDocxPath("artifacts/agent/run1/SUMMARY.DOCX")).toBe(true);
    expect(isDocxPath("docs/report.doc")).toBe(false);
    expect(isDocxPath("docs/report.md")).toBe(false);
    expect(isDocxPath("docs/report.docx.txt")).toBe(false);
  });

  it("SpaceFile принимает опциональный sha256", () => {
    const sha = "a".repeat(64);
    const parsed = SpaceFile.parse({
      path: "docs/q4.docx",
      size: 12345,
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      createdAt: "2026-12-12T10:00:00Z",
      sha256: sha,
      author: { user: "user:42" },
    });
    expect(parsed.sha256).toBe(sha);
    expect(
      SpaceFile.safeParse({
        path: "docs/q4.docx",
        size: 100,
        mediaType: "application/octet-stream",
        createdAt: "2026-12-12T10:00:00Z",
        sha256: "bad",
        author: { user: "user:42" },
      }).success,
    ).toBe(false);
  });

  it("withExtensions восстанавливает Artifact.doc в tool.finished и отбрасывает невалидный doc", () => {
    const validDoc = ArtifactDocMeta.parse({
      pageCount: 4,
      wordCount: 1280,
      sectionsCount: 5,
      fidelity: "lossless",
      visualStatus: "passed",
    });
    const raw = {
      type: "tool.finished",
      toolCallId: "tc-1",
      tool: "doc.create",
      outcome: "ok",
      artifact: {
        path: "artifacts/harness/r1/report.docx",
        title: "Отчёт Q4",
        mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        doc: validDoc,
      },
    };
    const baseParsed = { type: "tool.finished", toolCallId: "tc-1", tool: "doc.create", outcome: "ok" };
    const restored = withExtensions(baseParsed, raw) as { artifact?: Artifact };
    expect(restored.artifact).toEqual(raw.artifact);

    const badRaw = {
      ...raw,
      artifact: {
        ...raw.artifact,
        doc: { wordCount: -1, sectionsCount: 0, fidelity: "bad" },
      },
    };
    const restoredBad = withExtensions(baseParsed, badRaw) as { artifact?: Artifact };
    expect(restoredBad.artifact?.path).toBe("artifacts/harness/r1/report.docx");
    expect(restoredBad.artifact?.doc).toBeUndefined();
  });
});
