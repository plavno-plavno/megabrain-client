/**
 * Языки интерфейса и подстановка переводов — общее для main и renderer. Исходный язык — русский: ключ перевода —
 * русская строка из кода, строка без перевода показывается по-русски. Подстановки — `{имя}`.
 * Словари лежат в `renderer/lib/i18n/<язык>.json` (у русского словаря нет).
 */
export const LANGUAGES = ["ru", "en", "de", "es", "sv", "fi", "pl", "ar", "ur"] as const;
export type Language = (typeof LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = "ru";
/** Языки с письмом справа налево. */
export const RTL_LANGUAGES: readonly Language[] = ["ar", "ur"];

/** Формат даты и чисел для языка. */
export const LOCALE: Record<Language, string> = { ru: "ru-RU", en: "en-GB", de: "de-DE", es: "es-ES", sv: "sv-SE", fi: "fi-FI", pl: "pl-PL", ar: "ar", ur: "ur-PK" };

export type Vars = Record<string, string | number>;
export type Dict = Readonly<Record<string, string>>;

export const isLanguage = (v: unknown): v is Language => typeof v === "string" && (LANGUAGES as readonly string[]).includes(v);
export const isRtl = (lang: string) => (RTL_LANGUAGES as readonly string[]).includes(lang);

/** Язык из локали ОС или браузера (`en-US`, `pt_BR`, `ar`); неподдерживаемый — undefined. */
export function languageFromLocale(locale: string | undefined | null): Language | undefined {
  const base = (locale ?? "").toLowerCase().split(/[-_]/)[0];
  return isLanguage(base) ? base : undefined;
}

export const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s);

export function translate(dict: Dict, text: string, vars?: Vars): string {
  return fill(dict[text] || text, vars);
}
