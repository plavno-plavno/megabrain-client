import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export const fileName = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

const TEXT_PREVIEW_EXT = /\.(md|markdown|txt|json|jsonl|ya?ml|xml|html?|css|scss|csv|tsv|log|sql|js|mjs|cjs|ts|tsx|jsx|py|sh|ini|cfg|conf|toml|rtf)$/i;

export const isTextPreviewablePath = (path: string): boolean => TEXT_PREVIEW_EXT.test(path);

const HTML_EXT = /\.html?$/i;

export const isHtmlPath = (path: string): boolean => HTML_EXT.test(path);

const DOCX_EXT = /\.docx$/i;

export const isDocxPath = (path: string): boolean => DOCX_EXT.test(path);

const PDF_EXT = /\.pdf$/i;

export const isPdfPath = (path: string): boolean => PDF_EXT.test(path);

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp)$/i;

export const isImagePath = (path: string): boolean => IMAGE_EXT.test(path);

const TABULAR_EXT = /\.(xlsx|csv|tsv)$/i;

export const isTabularPath = (path: string): boolean => TABULAR_EXT.test(path);

export function inferSearchFileSection(path: string | undefined): "inbox/" | "docs/" | "artifacts/" | undefined {
  if (!path) return undefined;
  if (path.startsWith("inbox/")) return "inbox/";
  if (path.startsWith("docs/")) return "docs/";
  if (path.startsWith("artifacts/")) return "artifacts/";
  return undefined;
}
