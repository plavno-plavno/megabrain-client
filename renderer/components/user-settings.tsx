"use client";

import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { playCue, setSoundEnabled, soundEnabled } from "@/lib/sounds";
import { Mail, Volume2, Check, Languages, Moon, Settings2, Sun, X } from "lucide-react";
import { isLanguage, LANGUAGES, type Language } from "../../src/shared/i18n";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { usePagePreviewOcclude } from "./page-preview-occlusion";
import { LockControl } from "./workspace-lock";

const ProfilePhoto = lazy(() => import("./profile-photo").then((m) => ({ default: m.ProfilePhoto })));

const languages = LANGUAGES.map((code) => ({ code, name: new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code }));

function SoundPreferences({ account }: { account: string }) {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(() => ({ message: soundEnabled(account, "message"), notice: soundEnabled(account, "notice") }));
  return (
    <fieldset data-atlas="sounds" className="space-y-1 text-sm">
      <legend className="font-medium">{t("Звуки")}</legend>
      {(["message", "notice"] as const).map(cue => {
        const title = cue === "message" ? t("Новые сообщения") : t("Уведомления");
        return (
          <div key={cue} className="flex items-center gap-2">
            <label className="flex flex-1 items-center gap-2 cursor-pointer">
              <input type="checkbox" data-testid={"sound-" + cue} checked={enabled[cue]} onChange={(event) => {
                const checked = event.target.checked;
                setSoundEnabled(account, cue, checked);
                setEnabled(prev => ({ ...prev, [cue]: checked }));
              }} />
              {title}
            </label>
            <button type="button" data-testid={"play-" + cue} title={t("Прослушать")} aria-label={t("Прослушать") + " · " + title} className="rounded-lg p-2 text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => playCue(cue)}>
              <Volume2 className="size-4" />
            </button>
          </div>
        );
      })}
    </fieldset>
  );
}

export function UserSettings({ onChannels, account = "", compact, light, setLight, email, avatarUrl, customAvatar }: { onChannels?: () => void; account?: string; email?: string; avatarUrl?: string | null; customAvatar?: boolean; compact: boolean; light: boolean; setLight: (light: boolean) => void }) {
  const { t, lang } = useI18n();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const select = useRef<HTMLSelectElement>(null);
  usePagePreviewOcclude(open);

  useEffect(() => {
    if (!open) return;
    select.current?.focus();
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  const saveLanguage = async (language: Language) => {
    if (saving || language === lang) return;
    setFailed(false);
    setSaving(true);
    try {
      const result = await api()?.setLanguage(language);
      setFailed(!result?.ok);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const title = t("Настройки пользователя");
  return (
    <div ref={root}>
      <button
        ref={trigger}
        type="button"
        data-atlas="preferences" data-testid="user-settings"
        title={title}
        aria-label={title}
        aria-expanded={open}
        aria-controls="preferences"
        onClick={() => setOpen(!open)}
        className={cn(
          "flex h-10 items-center gap-3 rounded-lg px-3 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
          compact ? "w-10 justify-center" : "w-full",
          open && "bg-accent text-foreground",
        )}
      >
        <Settings2 className="size-5 shrink-0" />
        {!compact && <span className="truncate">{title}</span>}
      </button>
      {open && (
        <section
          id="preferences"
          aria-label={title}
          className="anim-rise fixed start-3 bottom-32 z-50 max-h-[calc(100dvh-9rem)] w-80 overflow-y-auto max-w-[calc(100vw-1.5rem)] space-y-4 rounded-2xl border border-border bg-card p-4 text-foreground shadow-xl"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold">{title}</h2>
            <button
              type="button"
              className="rounded-full p-1.5 hover:bg-accent"
              aria-label={t("Закрыть")}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
              }}
            >
              <X className="size-4" />
            </button>
          </div>
          <Suspense fallback={null}><ProfilePhoto email={email} avatarUrl={avatarUrl} custom={customAvatar} /></Suspense>
          <label className="block space-y-2 text-sm">
            <span className="flex items-center gap-2">
              <Languages className="size-4 text-muted-foreground" />
              {t("Язык интерфейса")}
            </span>
            <select
              ref={select}
              className="h-10 w-full rounded-xl border border-input bg-background px-3 disabled:opacity-60"
              data-testid="user-language"
              value={lang}
              disabled={saving}
              onChange={(e) => {
                if (isLanguage(e.target.value)) void saveLanguage(e.target.value);
              }}
            >
              {languages.map(({ code, name }) => (
                <option key={code} value={code} lang={code} dir="auto">
                  {name}
                </option>
              ))}
            </select>
          </label>
          {failed && (
            <p role="alert" className="text-sm text-danger">
              {t("Не удалось сохранить изменения.")}
            </p>
          )}
          <SoundPreferences account={account} />
          {onChannels && <button type="button" data-testid="nav-settings" className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-muted" onClick={()=>{setOpen(false);onChannels();}}><Mail size={16}/>{t("Каналы уведомлений")}</button>}
          <LockControl settings />
          <fieldset>
            <legend className="mb-2 text-sm">{t("Тема")}</legend>
            <div className="grid grid-cols-2 gap-2">
              {[false, true].map((value) => {
                const Icon = value ? Sun : Moon;
                return (
                  <button
                    key={String(value)}
                    type="button"
                    data-testid={value ? "theme-light" : "theme-dark"}
                    aria-pressed={value === light}
                    onClick={() => setLight(value)}
                    className={cn(
                      "rounded-xl border p-3 text-start text-sm transition-colors",
                      value ? "border-slate-300 bg-white text-slate-900" : "border-slate-700 bg-slate-950 text-white",
                      light === value && "ring-2 ring-brand ring-offset-1 ring-offset-card",
                    )}
                  >
                    <span className="mb-3 flex justify-between">
                      <Icon className="size-5" />
                      {light === value && <Check className="size-4" />}
                    </span>
                    {value ? t("Светлая тема") : t("Тёмная тема")}
                  </button>
                );
              })}
            </div>
          </fieldset>
        </section>
      )}
    </div>
  );
}
