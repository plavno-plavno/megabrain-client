import { isRtl } from "../../src/shared/i18n";

/** Page language and text direction (Arabic and Urdu are right-to-left). */
export function applyLanguage(lang: string) {
  document.documentElement.lang = lang;
  document.documentElement.dir = isRtl(lang) ? "rtl" : "ltr";
}
