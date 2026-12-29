"use client";

import "@/lib/zod-csp";
import { createContext, Fragment, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DEFAULT_LANGUAGE, fill, isLanguage, LOCALE, translate, type Dict, type Language, type Vars } from "../../../src/shared/i18n";
import { api, approvalApi } from "@/lib/api";
import { applyLanguage } from "@/lib/language";
import { loadMessages } from "./messages";

/**
 * UI translations. Keys are Russian strings from the code (client source language): the code stays readable,
 * and untranslated strings fall back to Russian. Placeholders use `{name}`. The main process selects the language
 * (cortex profile, last known, English) and sends it to the window; main reuses the same dictionaries for its own strings.
 */
export type { Vars };
export type T = (text: string, vars?: Vars) => string;

interface I18n {
  lang: Language;
  t: T;
  /** Date and number format for the language. */
  locale: string;
}

const Ctx = createContext<I18n>({ lang: DEFAULT_LANGUAGE, t: (s, v) => fill(s, v), locale: LOCALE[DEFAULT_LANGUAGE] });

export function I18nProvider({ lang, children }: { lang: Language; children: ReactNode }) {
  // The language dictionary loads as a separate file; until it arrives, the previous one remains displayed.
  const [dict, setDict] = useState<{ lang: Language; messages: Dict; ready: boolean }>({ lang: DEFAULT_LANGUAGE, messages: {}, ready: false });
  useEffect(() => {
    let live = true;
    void loadMessages(lang).then((messages) => live && setDict({ lang, messages, ready: true }));
    return () => {
      live = false;
    };
  }, [lang]);
  useEffect(() => applyLanguage(dict.lang), [dict.lang]);
  const value = useMemo<I18n>(() => ({ lang: dict.lang, t: (s, v) => translate(dict.messages, s, v), locale: LOCALE[dict.lang] }), [dict]);
  return dict.ready ? <Ctx.Provider value={value}>{children}</Ctx.Provider> : null;
}

/** Window language from main: main window uses `getLanguage` and the `language` event; approval window uses its own narrow method. */
function useAppLanguage(): Language {
  const [lang, setLang] = useState<Language>(DEFAULT_LANGUAGE);
  useEffect(() => {
    const set = (l: unknown) => isLanguage(l) && setLang(l);
    const main = api();
    if (main) {
      void main.getLanguage().then((r) => set(r.language));
      return main.onEvent((e) => e.kind === "language" && set(e.language));
    }
    const approval = approvalApi();
    if (approval) {
      const load = () => void approval.language().then(set);
      load();
      return approval.onChange(load);
    }
  }, []);
  return lang;
}

/** App root: language from main and its dictionary. */
export function AppI18n({ children }: { children: ReactNode }) {
  return <I18nProvider lang={useAppLanguage()}>{children}</I18nProvider>;
}

export const useI18n = () => useContext(Ctx);
export const useT = () => useContext(Ctx).t;

/** Translated string with markup at placeholder positions: `rich(t("Code to {phone}."), { phone: <b>{phone}</b> })`. */
export function rich(text: string, nodes: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const k = /^\{(\w+)\}$/.exec(part)?.[1];
    return <Fragment key={i}>{k !== undefined && k in nodes ? nodes[k] : part}</Fragment>;
  });
}
