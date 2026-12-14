import { readFileSync, writeFileSync } from "node:fs";
import { DEFAULT_LANGUAGE, isLanguage, isRtl, languageFromLocale, type Language } from "../shared/i18n.js";
import type { LanguageView } from "../shared/ui.js";
import { setCurrentLanguage } from "./i18n.js";

export interface LanguageServiceOptions {
  /** Profile file storing the last known language. */
  readonly file: string;
  /** OS locale (`app.getLocale()`). */
  readonly osLocale: () => string | undefined;
  /** Language from the user's cortex profile; undefined if the user is not signed in. */
  readonly fetchProfile: () => Promise<string> | undefined;
  readonly onChange?: (lang: Language) => void;
}

/**
 * UI language (translations live on the client; cortex stores only the code). Source is the user's cortex profile;
 * before sign-in or when cortex is unreachable, falls back to last known profile language, then OS locale, then Russian.
 */
export class LanguageService {
  private lang: Language;
  private generation = 0;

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

  /** Refresh language from the cortex profile; keeps the current one on network error. */
  async refresh(): Promise<Language> {
    const generation = ++this.generation;
    try {
      const remote = await this.o.fetchProfile();
      if (generation === this.generation && isLanguage(remote)) this.set(remote);
    } catch {
      // cortex unreachable — keep the last known language
    }
    return this.lang;
  }

  set(lang: Language): void {
    this.generation++;
    if (lang === this.lang && this.stored() === lang) return;
    const changed = lang !== this.lang;
    this.lang = lang;
    setCurrentLanguage(lang);
    try {
      writeFileSync(this.o.file, JSON.stringify({ language: lang }));
    } catch {
      // profile is not writable — language applies until restart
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
