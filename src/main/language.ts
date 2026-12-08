import { readFileSync, writeFileSync } from "node:fs";
import { DEFAULT_LANGUAGE, isLanguage, isRtl, languageFromLocale, type Language } from "../shared/i18n.js";
import type { LanguageView } from "../shared/ui.js";
import { setCurrentLanguage } from "./i18n.js";

export interface LanguageServiceOptions {
  /** Файл в профиле с последним известным языком. */
  readonly file: string;
  /** Локаль ОС (`app.getLocale()`). */
  readonly osLocale: () => string | undefined;
  /** Язык из профиля пользователя в cortex; undefined — пользователь не вошёл. */
  readonly fetchProfile: () => Promise<string> | undefined;
  readonly onChange?: (lang: Language) => void;
}

/**
 * Язык интерфейса (переводы — на клиенте, cortex хранит только код). Источник — профиль пользователя в cortex;
 * до входа или без связи с cortex — последний известный язык из профиля приложения, иначе язык ОС, иначе русский.
 */
export class LanguageService {
  private lang: Language;

  constructor(private readonly o: LanguageServiceOptions) {
    this.lang = this.stored() ?? languageFromLocale(o.osLocale()) ?? DEFAULT_LANGUAGE;
    setCurrentLanguage(this.lang);
  }

  get language(): Language {
    return this.lang;
  }

  view(): LanguageView {
    return { language: this.lang, rtl: isRtl(this.lang) };
  }

  /** Обновить язык из профиля cortex; ошибка связи оставляет прежний. */
  async refresh(): Promise<Language> {
    try {
      const remote = await this.o.fetchProfile();
      if (isLanguage(remote)) this.set(remote);
    } catch {
      // cortex недоступен — остаётся последний известный язык
    }
    return this.lang;
  }

  private set(lang: Language): void {
    if (lang === this.lang && this.stored() === lang) return;
    const changed = lang !== this.lang;
    this.lang = lang;
    setCurrentLanguage(lang);
    try {
      writeFileSync(this.o.file, JSON.stringify({ language: lang }));
    } catch {
      // профиль недоступен для записи — язык действует до перезапуска
    }
    if (changed) this.o.onChange?.(lang);
  }

  private stored(): Language | undefined {
    try {
      const v = (JSON.parse(readFileSync(this.o.file, "utf8")) as { language?: unknown }).language;
      return isLanguage(v) ? v : undefined;
    } catch {
      return undefined;
    }
  }
}
