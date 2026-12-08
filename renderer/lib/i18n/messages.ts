import type { Dict } from "../../../src/shared/i18n";

/** Словари: русская строка → перевод. Русский — исходный язык, словаря у него нет. Грузится только выбранный язык. */
const LOADERS: Record<string, () => Promise<{ default: Dict }>> = {
  en: () => import("./en.json"),
  de: () => import("./de.json"),
  es: () => import("./es.json"),
  sv: () => import("./sv.json"),
  fi: () => import("./fi.json"),
  pl: () => import("./pl.json"),
  ar: () => import("./ar.json"),
  ur: () => import("./ur.json"),
};
const cache: Record<string, Dict> = {};

export async function loadMessages(lang: string): Promise<Dict> {
  if (cache[lang]) return cache[lang];
  const load = LOADERS[lang];
  cache[lang] = load ? (await load()).default : {};
  return cache[lang];
}
