export type DocxKitErrorCode =
  | "INVALID_BLUEPRINT"
  | "DOC_TOO_LARGE"
  | "invalid_docx"
  | "ZIP_GUARD_EXCEEDED"
  | "INVALID_PATCH"
  | "BLOCK_NOT_FOUND";

export class DocxKitError extends Error {
  constructor(
    readonly code: DocxKitErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DocxKitError";
  }
}
