/**
 * UI languages and translation interpolation — shared between main and renderer. Source language is Russian: the translation key is
 * the Russian string from code, and an untranslated string is shown in Russian. Placeholders use `{name}`.
 * Dictionaries are located at `renderer/lib/i18n/<lang>.json` (Russian has no dictionary).
 */
export const LANGUAGES = ["ru", "en", "de", "es", "sv", "fi", "pl", "ar", "ur"] as const;
export type Language = (typeof LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = "ru";
/** Right-to-left languages. */
export const RTL_LANGUAGES: readonly Language[] = ["ar", "ur"];

/** Date and number format for the language. */
export const LOCALE: Record<Language, string> = { ru: "ru-RU", en: "en-GB", de: "de-DE", es: "es-ES", sv: "sv-SE", fi: "fi-FI", pl: "pl-PL", ar: "ar", ur: "ur-PK" };

export type Vars = Record<string, string | number>;
export type Dict = Readonly<Record<string, string>>;

export const isLanguage = (v: unknown): v is Language => typeof v === "string" && (LANGUAGES as readonly string[]).includes(v);
export const isRtl = (lang: string) => (RTL_LANGUAGES as readonly string[]).includes(lang);

/** Language from OS or browser locale (`en-US`, `pt_BR`, `ar`); returns undefined if unsupported. */
export function languageFromLocale(locale: string | undefined | null): Language | undefined {
  const base = (locale ?? "").toLowerCase().split(/[-_]/)[0];
  return isLanguage(base) ? base : undefined;
}

export const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s);

export function translate(dict: Dict, text: string, vars?: Vars): string {
  return fill(dict[text] || text, vars);
}
