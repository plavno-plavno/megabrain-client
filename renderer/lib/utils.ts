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
