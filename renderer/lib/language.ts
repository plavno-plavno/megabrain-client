import { isRtl } from "../../src/shared/i18n";

/** Язык страницы и направление письма (арабский и урду — справа налево). */
export function applyLanguage(lang: string) {
  document.documentElement.lang = lang;
  document.documentElement.dir = isRtl(lang) ? "rtl" : "ltr";
}
