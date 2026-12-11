import ar from "../../renderer/lib/i18n/ar.json";
import de from "../../renderer/lib/i18n/de.json";
import en from "../../renderer/lib/i18n/en.json";
import es from "../../renderer/lib/i18n/es.json";
import fi from "../../renderer/lib/i18n/fi.json";
import pl from "../../renderer/lib/i18n/pl.json";
import sv from "../../renderer/lib/i18n/sv.json";
import ur from "../../renderer/lib/i18n/ur.json";
import { DEFAULT_LANGUAGE, translate, type Dict, type Language, type Vars } from "../shared/i18n.js";

/**
 * User-facing main strings (OS notifications, system dialogs, window titles) sharing the same dictionaries
 * as the renderer. Dictionaries are bundled into main (esbuild inlines JSON), requiring no extra files in the package.
 */
const DICTS: Partial<Record<Language, Dict>> = { en, de, es, sv, fi, pl, ar, ur };

export function translateFor(lang: Language, text: string, vars?: Vars): string {
  return translate(DICTS[lang] ?? {}, text, vars);
}

let current: Language = DEFAULT_LANGUAGE;

/** Current UI language (selected by `LanguageService`). */
export const currentLanguage = () => current;
export function setCurrentLanguage(lang: Language): void {
  current = lang;
}

/** Translate a main string into the current UI language. */
export const tr = (text: string, vars?: Vars) => translateFor(current, text, vars);
