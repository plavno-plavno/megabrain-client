import { z } from "zod";
import {
  DocBlueprint,
  DocFidelity,
  DocImportWarning,
  DocTemplateId,
  type DocAlign,
  type DocBlock,
  type DocCalloutTone,
  type DocHeaderFooter,
  type DocPage,
  type DocPageMargins,
  type DocPageOrientation,
  type DocPageSize,
  type DocRun,
  type DocTheme,
} from "./docx-kit/schema";
import { DOCX_MAX_BYTES, DOCX_MAX_IMAGE_BYTES, DOCX_MIME, isSafeDocLink, isSafeDocxRasterDataUri } from "./docx-kit/sanitize";
import { SpacePath } from "./page-agent";
import { SpaceId } from "./spaces";

export {
  DOCX_MAX_BYTES,
  DOCX_MAX_IMAGE_BYTES,
  DOCX_MIME,
  DocBlueprint,
  DocFidelity,
  DocImportWarning,
  DocTemplateId,
  isSafeDocLink,
  isSafeDocxRasterDataUri,
};
export type {
  DocAlign,
  DocBlock,
  DocCalloutTone,
  DocHeaderFooter,
  DocPage,
  DocPageMargins,
  DocPageOrientation,
  DocPageSize,
  DocRun,
  DocTheme,
};

const DOCX_EXT_RE = /\.docx$/i;

/** Whether a space path points to a Microsoft Word (`.docx`) document. */
export const isDocxPath = (path: string): boolean => DOCX_EXT_RE.test(path);

/** Space path restricted to user sections (`inbox/`, `docs/`, `artifacts/`) ending with `.docx`. */
export const DocxSpacePath = SpacePath.refine(isDocxPath, { message: "path must end with .docx" });

export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/i);

export const ArtifactDocVisualStatus = z.enum(["passed", "skipped", "warnings"]);
export type ArtifactDocVisualStatus = z.infer<typeof ArtifactDocVisualStatus>;

/** Canonical metadata on `tool.finished.artifact.doc` (exact parity with `megabrain-core`). */
export const ArtifactDocMeta = z.object({
  pageCount: z.number().int().positive().optional(),
  wordCount: z.number().int().nonnegative(),
  sectionsCount: z.number().int().nonnegative(),
  fidelity: DocFidelity,
  visualStatus: ArtifactDocVisualStatus.optional(),
  visualIssues: z.array(z.string().max(500)).max(20).optional(),
});
export type ArtifactDocMeta = z.infer<typeof ArtifactDocMeta>;

export const DOC_VISUAL_STATUS_LABELS: Readonly<Record<ArtifactDocVisualStatus, string>> = {
  passed: "Проверено",
  warnings: "С замечаниями",
  skipped: "Без визуальной проверки",
};

export const DOC_IMPORT_WARNING_LABELS: Readonly<Record<DocImportWarning, string>> = {
  smartart: "Обнаружены диаграммы SmartArt — упрощены при импорте",
  floating_shapes: "Обнаружены плавающие фигуры — могут быть опущены",
  macros: "Обнаружены макросы VBA — отключены из соображений безопасности",
  track_changes: "Обнаружены исправления рецензирования (Track Changes)",
  comments: "Обнаружены комментарии MS Word — не отображаются при редактировании",
  unsupported_elements: "Обнаружены неподдерживаемые элементы или небезопасные ссылки/изображения",
};

export const DocxReadInput = z
  .object({
    path: DocxSpacePath,
    spaceId: SpaceId.optional(),
  })
  .strict();
export type DocxReadInput = z.infer<typeof DocxReadInput>;

export const DocxWriteInput = z
  .object({
    path: DocxSpacePath,
    blueprint: DocBlueprint,
    expectedSha256: Sha256Hex.optional(),
    spaceId: SpaceId.optional(),
  })
  .strict();
export type DocxWriteInput = z.infer<typeof DocxWriteInput>;

export const DocxCreateInput = z
  .object({
    name: z.string().trim().min(1).max(160),
    title: z.string().trim().max(500).optional(),
    template: DocTemplateId.optional(),
    spaceId: SpaceId.optional(),
  })
  .strict();
export type DocxCreateInput = z.infer<typeof DocxCreateInput>;

export interface DocxReadResult {
  readonly blueprint: DocBlueprint;
  readonly sha256: string;
  readonly fidelity: DocFidelity;
  readonly warnings: readonly DocImportWarning[];
  readonly wordCount: number;
  readonly sectionsCount: number;
  readonly estimatedPages: number;
  readonly size: number;
}

export interface DocxWriteResult {
  readonly file: {
    readonly path: string;
    readonly size: number;
    readonly mediaType: string;
    readonly createdAt: string;
    readonly sha256?: string;
    readonly author: { readonly user: string; readonly agent?: string; readonly runId?: string };
  };
  readonly sha256: string;
  readonly wordCount: number;
  readonly sectionsCount: number;
  readonly estimatedPages: number;
}

export interface DocxCreateResult {
  readonly file: DocxWriteResult["file"];
  readonly blueprint: DocBlueprint;
  readonly sha256: string;
  readonly wordCount: number;
  readonly sectionsCount: number;
  readonly estimatedPages: number;
}
