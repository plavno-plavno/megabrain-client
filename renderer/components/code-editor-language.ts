/**
 * Lightweight language label & identifier resolver for file paths.
 * Intentionally has ZERO `@codemirror/*` or `@lezer/*` imports so startup screens and preview headers
 * never pull CodeMirror 6 or its 9 grammar parsers into the initial JS bundle.
 */

export type CodeLanguageId =
  | "markdown"
  | "json"
  | "yaml"
  | "xml"
  | "html"
  | "css"
  | "javascript"
  | "jsx"
  | "typescript"
  | "tsx"
  | "python"
  | "sql"
  | "csv"
  | "tsv"
  | "log"
  | "plaintext";

export interface CodeLanguageMeta {
  readonly id: CodeLanguageId;
  readonly label: string;
}

export function languageMetaForPath(path: string): CodeLanguageMeta {
  const m = /\.([a-z0-9]+)$/i.exec(path);
  const ext = m?.[1]?.toLowerCase() ?? "";
  switch (ext) {
    case "md":
    case "markdown":
      return { id: "markdown", label: "Markdown" };
    case "json":
    case "jsonl":
      return { id: "json", label: "JSON" };
    case "yaml":
    case "yml":
      return { id: "yaml", label: "YAML" };
    case "xml":
    case "svg":
      return { id: "xml", label: "XML" };
    case "html":
    case "htm":
      return { id: "html", label: "HTML" };
    case "css":
    case "scss":
      return { id: "css", label: "CSS" };
    case "js":
    case "mjs":
    case "cjs":
      return { id: "javascript", label: "JavaScript" };
    case "jsx":
      return { id: "jsx", label: "JSX" };
    case "ts":
      return { id: "typescript", label: "TypeScript" };
    case "tsx":
      return { id: "tsx", label: "TSX" };
    case "py":
      return { id: "python", label: "Python" };
    case "sql":
      return { id: "sql", label: "SQL" };
    case "csv":
      return { id: "csv", label: "CSV" };
    case "tsv":
      return { id: "tsv", label: "TSV" };
    case "log":
      return { id: "log", label: "Log" };
    default:
      return { id: "plaintext", label: "Plain Text" };
  }
}

export function languageIdForPath(path: string): CodeLanguageId {
  return languageMetaForPath(path).id;
}

export function languageLabelForPath(path: string): string {
  return languageMetaForPath(path).label;
}
