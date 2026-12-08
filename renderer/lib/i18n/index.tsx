"use client";

import { createContext, Fragment, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { DEFAULT_LANGUAGE, fill, isLanguage, LOCALE, translate, type Dict, type Language, type Vars } from "../../../src/shared/i18n";
import { api, approvalApi } from "@/lib/api";
import { applyLanguage } from "@/lib/language";
import { loadMessages } from "./messages";

/**
 * Переводы интерфейса. Ключ — русская строка из кода (исходный язык клиента): код остаётся читаемым,
 * а строка без перевода показывается по-русски. Подстановки — `{имя}`. Язык выбирает main (профиль в cortex,
 * последний известный, язык ОС) и сообщает его окну; те же словари main использует для своих строк.
 */
export type { Vars };
export type T = (text: string, vars?: Vars) => string;

interface I18n {
  lang: Language;
  t: T;
  /** Формат даты и чисел для языка. */
  locale: string;
}

const Ctx = createContext<I18n>({ lang: DEFAULT_LANGUAGE, t: (s, v) => fill(s, v), locale: LOCALE[DEFAULT_LANGUAGE] });

export function I18nProvider({ lang, children }: { lang: Language; children: ReactNode }) {
  // Словарь языка грузится отдельным файлом; пока он не пришёл, показывается прежний.
  const [dict, setDict] = useState<{ lang: Language; messages: Dict }>({ lang: DEFAULT_LANGUAGE, messages: {} });
  useEffect(() => {
    let live = true;
    void loadMessages(lang).then((messages) => live && setDict({ lang, messages }));
    return () => {
      live = false;
    };
  }, [lang]);
  useEffect(() => applyLanguage(dict.lang), [dict.lang]);
  const value = useMemo<I18n>(() => ({ lang: dict.lang, t: (s, v) => translate(dict.messages, s, v), locale: LOCALE[dict.lang] }), [dict]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Язык окна от main: главное окно — `getLanguage` и событие `language`, окно согласования — свой узкий метод. */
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

/** Корень приложения: язык из main и словарь к нему. */
export function AppI18n({ children }: { children: ReactNode }) {
  return <I18nProvider lang={useAppLanguage()}>{children}</I18nProvider>;
}

export const useI18n = () => useContext(Ctx);
export const useT = () => useContext(Ctx).t;

/** Переведённая строка с разметкой на месте подстановок: `rich(t("Код на {phone}."), { phone: <b>{phone}</b> })`. */
export function rich(text: string, nodes: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const k = /^\{(\w+)\}$/.exec(part)?.[1];
    return <Fragment key={i}>{k !== undefined && k in nodes ? nodes[k] : part}</Fragment>;
  });
}
