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
 * Строки main, которые видит пользователь (уведомления ОС, системные диалоги, заголовки окон), — с теми же словарями,
 * что у renderer'а. Словари входят в сборку main (esbuild встраивает JSON), отдельных файлов в пакете не нужно.
 */
const DICTS: Partial<Record<Language, Dict>> = { en, de, es, sv, fi, pl, ar, ur };

export function translateFor(lang: Language, text: string, vars?: Vars): string {
  return translate(DICTS[lang] ?? {}, text, vars);
}

let current: Language = DEFAULT_LANGUAGE;

/** Текущий язык интерфейса (выбирает `LanguageService`). */
export const currentLanguage = () => current;
export function setCurrentLanguage(lang: Language): void {
  current = lang;
}

/** Перевод строки main на текущий язык интерфейса. */
export const tr = (text: string, vars?: Vars) => translateFor(current, text, vars);
