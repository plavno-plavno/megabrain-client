"use client";

import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, Bell, Check, Mail, MessageCircle, MonitorSmartphone, RotateCw, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Page } from "@/components/page";
import { SpiralMark } from "@/components/ui/spring-logo";
import { api, type MailProvider, type NotificationSettings } from "@/lib/api";
import { rich, useT, type T } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Notification setup wizard (cortex change `notification-setup-wizard`): guides the user through channel
 * selection, browser sign-in for Gmail or Outlook, or WhatsApp phone code verification and a test notification.
 */

type Step = "overview" | "choose" | "mail" | "mail-wait" | "phone" | "code" | "done";

const PROVIDER: Record<MailProvider, { name: string; company: string; tile: string }> = {
  google: { name: "Gmail", company: "Google", tile: "bg-[linear-gradient(135deg,#ea4335,#c5221f)]" },
  microsoft: { name: "Outlook", company: "Microsoft", tile: "bg-[linear-gradient(135deg,#1a8cff,#0a5fb4)]" },
};
const WHATSAPP_TILE = "bg-[linear-gradient(135deg,#2bd46b,#128c4a)]";
const APP_TILE = "bg-[linear-gradient(135deg,#5b45d6,#2a1b74)]";
const RESEND_SEC = 60;

/** Whether the user has an active external channel besides SSO work email. */
export const hasPersonalChannel = (s: NotificationSettings) => s.phone !== null || s.mailbox?.state === "connected";

function describe(s: NotificationSettings, t: T): { title: string; detail: string; icon: ReactNode; tile: string; appOnly?: boolean } {
  if (s.channel === "whatsapp" && s.phone) return { title: "WhatsApp", detail: s.phone, icon: <MessageCircle className="h-5 w-5" />, tile: WHATSAPP_TILE };
  if (s.mailbox?.state === "connected")
    return { title: PROVIDER[s.mailbox.provider].name, detail: s.mailbox.address, icon: <Mail className="h-5 w-5" />, tile: PROVIDER[s.mailbox.provider].tile };
  if (s.email) return { title: t("Рабочая почта"), detail: s.email, icon: <Mail className="h-5 w-5" />, tile: APP_TILE };
  return {
    title: t("Только в приложении"),
    detail: t("Пока приложение закрыто, уведомления ждут вас здесь"),
    icon: <MonitorSmartphone className="h-5 w-5" />,
    tile: APP_TILE,
    appOnly: true,
  };
}

/** Selection tile: colored service icon, title, and hint. */
function Tile({
  icon,
  tile,
  title,
  hint,
  onClick,
  disabled,
  testId,
  selected,
}: {
  icon: ReactNode;
  tile: string;
  title: string;
  hint: string;
  onClick: () => void;
  disabled?: boolean;
  testId: string;
  selected?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
      className={cn(
        "group anim-rise flex w-full items-center gap-4 rounded-2xl border bg-card px-4 py-4 text-start transition-[border-color,background-color] duration-700 [transition-timing-function:var(--ease-out)]",
        disabled ? "cursor-not-allowed border-border opacity-45" : "border-border hover:border-foreground/25 hover:bg-foreground/[0.03]",
        selected && "border-foreground/60",
      )}
    >
      <span
        className={cn(
          "grid h-12 w-12 shrink-0 place-items-center rounded-2xl text-white shadow-md transition-transform duration-700 [transition-timing-function:var(--ease-out)]",
          !disabled && "group-hover:scale-[1.04]",
          tile,
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </button>
  );
}

/** Six-digit code input cells: single-digit entry, full paste support, auto-submit on the sixth digit. */
function CodeInput({ onComplete, disabled, error }: { onComplete: (code: string) => void; disabled: boolean; error: boolean }) {
  const t = useT();
  const [digits, setDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  useEffect(() => refs.current[0]?.focus(), []);
  useEffect(() => {
    // On error, clear all cells and move focus to the first one.
    if (error) {
      setDigits(["", "", "", "", "", ""]);
      refs.current[0]?.focus();
    }
  }, [error]);
  const fill = (next: string[]) => {
    setDigits(next);
    if (next.every((d) => d !== "")) onComplete(next.join(""));
  };
  const change = (i: number, v: string) => {
    const d = v.replace(/\D/g, "").slice(-1);
    const next = [...digits];
    next[i] = d;
    if (d && i < 5) refs.current[i + 1]?.focus();
    fill(next);
  };
  const key = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !digits[i] && i > 0) refs.current[i - 1]?.focus();
  };
  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    const d = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (d.length < 2) return;
    e.preventDefault();
    const next = Array.from({ length: 6 }, (_, k) => d[k] ?? "");
    refs.current[Math.min(d.length, 5)]?.focus();
    fill(next);
  };
  return (
    // Code always reads left-to-right even in RTL layouts.
    <div dir="ltr" className={cn("flex gap-2", error && "otp-shake")} data-testid="otp">
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el;
          }}
          value={d}
          disabled={disabled}
          inputMode="numeric"
          autoComplete={i === 0 ? "one-time-code" : "off"}
          aria-label={t("Цифра {n}", { n: i + 1 })}
          onChange={(e) => change(i, e.target.value)}
          onKeyDown={(e) => key(i, e)}
          onPaste={paste}
          data-testid={`otp-${i}`}
          className={cn(
            "h-14 w-11 rounded-xl border bg-transparent text-center text-2xl font-semibold tabular-nums outline-none transition-[border-color,transform] duration-300",
            d ? "border-foreground/70 scale-[1.04]" : "border-input",
            "focus:border-[#7a5cff]",
            error && "border-red-400/70",
          )}
        />
      ))}
    </div>
  );
}

function Back({ onClick }: { onClick: () => void }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="wizard-back"
      className="anim-fade inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="h-4 w-4 rtl:-scale-x-100" /> {t("Назад")}
    </button>
  );
}

function Lead({ children }: { children: ReactNode }) {
  return <p className="anim-rise text-[15px] leading-relaxed text-foreground/80">{children}</p>;
}

export function Settings() {
  const t = useT();
  const [s, setS] = useState<NotificationSettings | null>(null);
  const [step, setStep] = useState<Step>("overview");
  const [provider, setProvider] = useState<MailProvider>("google");
  const [phone, setPhone] = useState("");
  const [verificationId, setVerificationId] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [codeError, setCodeError] = useState(0);
  const [testSent, setTestSent] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api()?.getNotificationSettings();
    if (!r) return null;
    if (!r.ok) {
      setMsg(r.error.message);
      return null;
    }
    setS(r.value);
    return r.value;
  }, []);

  useEffect(() => {
    void load().then((v) => {
      // A mailbox requiring re-authentication is also shown in the summary with a warning.
      if (v && v.phone === null && v.mailbox === null) setStep("choose");
    });
  }, [load]);

  // Waiting for mailbox sign-in: polls profile state until cortex marks the mailbox as connected.
  useEffect(() => {
    if (step !== "mail-wait") return;
    const t = setInterval(() => {
      void load().then((v) => {
        if (v?.mailbox?.provider === provider && v.mailbox.state === "connected") {
          void api()?.saveNotificationSettings({ channel: "email" });
          setStep("done");
        }
      });
    }, 2000);
    return () => clearInterval(t);
  }, [step, provider, load]);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  const go = (next: Step) => {
    setMsg(null);
    setStep(next);
  };

  const connectMail = async (p: MailProvider) => {
    setProvider(p);
    setBusy(true);
    const r = await api()?.connectMailbox(p);
    setBusy(false);
    if (r?.ok) go("mail-wait");
    else if (r) setMsg(r.error.message);
  };

  const sendCode = async () => {
    setBusy(true);
    const r = await api()?.startPhoneVerification(phone.replace(/[\s()-]/g, ""));
    setBusy(false);
    if (!r) return;
    if (r.ok) {
      setVerificationId(r.value.verificationId);
      setResendIn(RESEND_SEC);
      go("code");
    } else
      setMsg(
        r.error.code === "invalid_phone"
          ? t("Похоже, номер записан не полностью. Укажите его с кодом страны, например +48 512 345 678.")
          : r.error.code === "too_soon"
            ? t("Код уже отправлен — новый можно запросить через минуту.")
            : r.error.message,
      );
  };

  const confirm = async (code: string) => {
    if (!verificationId) return;
    setBusy(true);
    const r = await api()?.confirmPhone(verificationId, code);
    if (r?.ok) {
      const saved = await api()?.saveNotificationSettings({ channel: "whatsapp" });
      setS(saved?.ok ? saved.value : r.value);
      setBusy(false);
      go("done");
      return;
    }
    setBusy(false);
    if (!r) return;
    setCodeError((n) => n + 1);
    if (r.error.code === "wrong_code") setMsg(t("Код не подошёл. Осталось попыток: {n}.", { n: r.error.attemptsLeft ?? t("несколько") }));
    else if (r.error.code === "too_many_attempts" || r.error.code === "not_found") {
      setMsg(t("Код больше не действует. Запросите новый."));
      setVerificationId(null);
    } else setMsg(r.error.message);
  };

  const sendTest = async () => {
    setBusy(true);
    const r = await api()?.requestTestNotification();
    setBusy(false);
    if (r?.ok && s) {
      const d = describe(s, t);
      setTestSent(d.appOnly ? t("Отправили — уведомление появится здесь.") : t("Отправили — загляните в {channel}: {detail}.", { channel: d.title, detail: d.detail }));
    } else if (r && !r.ok) setTestSent(r.error.code === "too_soon" ? t("Пробное уже в пути — следующее можно через полминуты.") : r.error.message);
  };

  const disconnect = async () => {
    setBusy(true);
    const r = s?.mailbox ? await api()?.disconnectMailbox() : await api()?.removePhone();
    setBusy(false);
    if (r?.ok) {
      setS(r.value);
      go(hasPersonalChannel(r.value) ? "overview" : "choose");
    } else if (r) setMsg(r.error.message);
  };

  const lead =
    step === "overview" ? t("Куда Meridian0 пишет вам, когда приложение закрыто.") : t("Задача готова, а приложение закрыто? Расскажем, куда сообщить — это займёт минуту.");

  return (
    <Page testId="settings" title={t("Каналы уведомлений")} lead={lead}>
      <div key={step} className="stagger space-y-4 [&>*]:anim-rise" data-testid={`wizard-${step}`}>
        {step === "overview" && s ? (
          <>
            {(() => {
              const d = describe(s, t);
              return (
                <div className="flex items-center gap-4 rounded-2xl border border-border bg-card px-5 py-5" data-testid="settings-current">
                  <span className={cn("grid h-12 w-12 shrink-0 place-items-center rounded-2xl text-white", d.tile)}>{d.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium">{d.title}</span>
                    <span className="block truncate text-sm text-muted-foreground">{d.detail}</span>
                  </span>
                  <Check className="h-5 w-5 text-success" />
                </div>
              );
            })()}
            {s.mailbox?.state === "reauth_required" ? (
              <p className="rounded-2xl border border-amber-300/30 bg-amber-300/[0.06] px-4 py-3 text-sm text-warning" data-testid="reauth">
                {t("{provider} больше не пускает Meridian0 в ящик {address}. Пока письма идут на рабочую почту — войдите ещё раз, чтобы вернуть.", {
                  provider: PROVIDER[s.mailbox.provider].name,
                  address: s.mailbox.address,
                })}{" "}
                <button
                  type="button"
                  className="underline underline-offset-4 hover:text-foreground"
                  onClick={() => void connectMail(s.mailbox?.provider ?? "google")}
                  data-testid="reauth-login"
                >
                  {t("Войти ещё раз")}
                </button>
              </p>
            ) : null}
            <div className="flex flex-wrap gap-3">
              <Button type="button" onClick={() => go("choose")} data-testid="wizard-change" className="[--fill:#4a2fb8] [--fill-fg:#fff]">
                {t("Настроить заново")}
              </Button>
              <Button type="button" variant="outline" onClick={() => void sendTest()} disabled={busy} data-testid="wizard-test">
                <Send className="h-4 w-4" /> {t("Прислать пробное")}
              </Button>
              {s.mailbox || s.phone ? (
                <Button type="button" variant="ghost" onClick={() => void disconnect()} disabled={busy} data-testid="wizard-disconnect">
                  <X className="h-4 w-4" /> {t("Отключить {channel}", { channel: s.mailbox ? PROVIDER[s.mailbox.provider].name : "WhatsApp" })}
                </Button>
              ) : null}
            </div>
            {testSent ? (
              <p className="anim-rise text-sm text-muted-foreground" data-testid="test-sent">
                {t(testSent)}
              </p>
            ) : null}
          </>
        ) : null}

        {step === "choose" && s ? (
          <>
            <Lead>{t("Где вам удобнее получать сообщения?")}</Lead>
            <Tile
              testId="pick-whatsapp"
              tile={WHATSAPP_TILE}
              icon={<MessageCircle className="h-6 w-6" />}
              title="WhatsApp"
              hint={t("Короткое сообщение на телефон. Номер подтвердим кодом.")}
              onClick={() => go("phone")}
            />
            <Tile
              testId="pick-mail"
              tile="bg-[linear-gradient(135deg,#ea4335_0%,#ea4335_45%,#1a8cff_55%,#1a8cff_100%)]"
              icon={<Mail className="h-6 w-6" />}
              title={t("Почта")}
              hint={t("Gmail или Outlook — войдёте в свой ящик, и письма придут прямо во «Входящие».")}
              onClick={() => go("mail")}
            />
            <Tile
              testId="pick-app"
              tile={APP_TILE}
              icon={<Bell className="h-6 w-6" />}
              title={t("Пока не нужно")}
              hint={s.email ? t("Уведомления будут в приложении и на рабочую почту {email}.", { email: s.email }) : t("Уведомления будут ждать вас в приложении.")}
              onClick={() => {
                dismissPrompt();
                go("overview");
              }}
            />
          </>
        ) : null}

        {step === "mail" && s ? (
          <>
            <Back onClick={() => go("choose")} />
            <Lead>{t("Какой почтой вы пользуетесь? Мы откроем страницу входа в браузере — пароль вводится только там, Meridian0 его не видит.")}</Lead>
            {(["google", "microsoft"] as const).map((p) => {
              const available = s.mailProviders.includes(p);
              return (
                <Tile
                  key={p}
                  testId={`provider-${p}`}
                  tile={PROVIDER[p].tile}
                  icon={<Mail className="h-6 w-6" />}
                  title={PROVIDER[p].name}
                  hint={available ? t("Войти через {company}", { company: PROVIDER[p].company }) : t("Администратор ещё не включил этот вариант")}
                  disabled={!available || busy}
                  onClick={() => void connectMail(p)}
                />
              );
            })}
          </>
        ) : null}

        {step === "mail-wait" ? (
          <>
            <div className="flex items-center gap-4 rounded-2xl border border-border bg-card px-5 py-5">
              <SpiralMark spin className="h-9 w-9" />
              <div>
                <p className="text-[15px] font-medium">{t("Ждём вас в браузере…")}</p>
                <p className="text-sm text-muted-foreground">
                  {t("Войдите в {provider} и разрешите Meridian0 отправлять вам письма. Как только закончите — эта страница сама продолжит.", {
                    provider: PROVIDER[provider].name,
                  })}
                </p>
              </div>
            </div>
            <ol className="space-y-2 text-sm text-muted-foreground">
              <li>{t("1. Выберите свой аккаунт {company}.", { company: PROVIDER[provider].company })}</li>
              <li>{t("2. Нажмите «Разрешить» — так Meridian0 сможет присылать письма вам самим. Читать почту он не будет.")}</li>
              <li>{t("3. Вернитесь сюда.")}</li>
            </ol>
            <div className="flex flex-wrap gap-3">
              <Button type="button" variant="outline" onClick={() => void connectMail(provider)} disabled={busy} data-testid="mail-reopen">
                <RotateCw className="h-4 w-4" /> {t("Открыть страницу входа ещё раз")}
              </Button>
              <Button type="button" variant="ghost" onClick={() => go("mail")}>
                {t("Выбрать другую почту")}
              </Button>
            </div>
          </>
        ) : null}

        {step === "phone" ? (
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void sendCode();
            }}
          >
            <Back onClick={() => go("choose")} />
            <Lead>{t("На какой номер прислать? Мы отправим в WhatsApp код из шести цифр — так убедимся, что номер ваш.")}</Lead>
            <label className="underline-field block border-b border-input pt-2 text-sm" data-filled={String(phone !== "")}>
              <span className="float-label pointer-events-none block text-muted-foreground">{t("Номер с кодом страны")}</span>
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                inputMode="tel"
                autoComplete="tel"
                dir="ltr"
                placeholder={phone === "" ? "" : "+48 512 345 678"}
                className="block w-full bg-transparent py-2 text-start text-lg tracking-wide outline-none rtl:text-end"
                data-testid="phone"
                autoFocus
              />
            </label>
            <Button type="submit" disabled={busy || phone.replace(/\D/g, "").length < 7} data-testid="send-code" className="[--fill:#1f9d57] [--fill-fg:#fff]">
              {busy ? <SpiralMark spin tone="current" className="h-4 w-4" /> : <MessageCircle className="h-4 w-4" />} {t("Прислать код")}
            </Button>
          </form>
        ) : null}

        {step === "code" ? (
          <>
            <Back onClick={() => go("phone")} />
            <Lead>
              {rich(t("Отправили код в WhatsApp на {phone}. Введите его здесь."), {
                phone: (
                  <b dir="ltr" className="font-medium text-foreground">
                    {phone}
                  </b>
                ),
              })}
            </Lead>
            <CodeInput key={verificationId ?? "expired"} onComplete={(c) => void confirm(c)} disabled={busy || !verificationId} error={codeError > 0} />
            <div className="flex items-center gap-3 text-sm text-muted-foreground">
              {busy ? <SpiralMark spin className="h-4 w-4" /> : null}
              {resendIn > 0 ? (
                <span data-testid="resend-timer">{t("Новый код можно запросить через {sec} с", { sec: resendIn })}</span>
              ) : (
                <button type="button" onClick={() => void sendCode()} className="underline underline-offset-4 hover:text-foreground" data-testid="resend">
                  {t("Прислать код ещё раз")}
                </button>
              )}
            </div>
          </>
        ) : null}

        {step === "done" && s ? (
          <>
            <div className="flex flex-col items-center gap-4 rounded-2xl border border-border bg-card px-5 py-10 text-center">
              <span className="done-pop grid h-16 w-16 place-items-center rounded-full bg-[#4a2fb8] text-white">
                <Check className="h-8 w-8" />
              </span>
              <p className="text-xl font-semibold" data-testid="done-title">
                {t("Готово! {channel} подключён.", { channel: describe(s, t).title })}
              </p>
              <p className="max-w-md text-sm text-muted-foreground">
                {t("Когда приложение закрыто, сообщения о готовых задачах и сработавших наблюдениях придут сюда: {detail}.", { detail: describe(s, t).detail })}
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <Button type="button" onClick={() => void sendTest()} disabled={busy} data-testid="wizard-test" className="[--fill:#4a2fb8] [--fill-fg:#fff]">
                <Send className="h-4 w-4" /> {t("Прислать пробное уведомление")}
              </Button>
              <Button type="button" variant="ghost" onClick={() => go("overview")}>
                {t("К настройкам")}
              </Button>
            </div>
            {testSent ? (
              <p className="anim-rise text-sm text-muted-foreground" data-testid="test-sent">
                {t(testSent)}
              </p>
            ) : null}
          </>
        ) : null}

        {msg ? (
          <p className="anim-rise text-sm text-danger" data-testid="settings-msg" role="alert">
            {t(msg)}
          </p>
        ) : null}
      </div>
    </Page>
  );
}

const PROMPT_KEY = "mb.notifications-prompt-dismissed";
const dismissPrompt = () => {
  try {
    localStorage.setItem(PROMPT_KEY, "1");
  } catch {
    // storage unavailable — the prompt will simply be shown again
  }
};

/** Prompt shown in an empty conversation until the user configures a notification channel. */
export function NotificationPrompt({ onSetup }: { onSetup: () => void }) {
  const t = useT();
  const [show, setShow] = useState(false);
  useEffect(() => {
    let dismissed: boolean;
    try {
      dismissed = localStorage.getItem(PROMPT_KEY) === "1";
    } catch {
      dismissed = false;
    }
    if (dismissed) return;
    void api()
      ?.getNotificationSettings()
      .then((r) => setShow(!!r?.ok && !hasPersonalChannel(r.value)));
  }, []);
  if (!show) return null;
  return (
    <div className="anim-rise mt-6 flex w-full items-center gap-4 rounded-2xl border border-border bg-card px-4 py-4 text-start [--delay:350ms]" data-testid="notify-prompt">
      <span className="flex -space-x-2">
        <span className={cn("grid h-9 w-9 place-items-center rounded-xl text-white ring-2 ring-card", WHATSAPP_TILE)}>
          <MessageCircle className="h-4 w-4" />
        </span>
        <span className={cn("grid h-9 w-9 place-items-center rounded-xl text-white ring-2 ring-card", PROVIDER.google.tile)}>
          <Mail className="h-4 w-4" />
        </span>
        <span className={cn("grid h-9 w-9 place-items-center rounded-xl text-white ring-2 ring-card", PROVIDER.microsoft.tile)}>
          <Mail className="h-4 w-4" />
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{t("Сообщать вам, когда приложение закрыто?")}</span>
        <span className="block text-xs text-muted-foreground">{t("Подключите WhatsApp, Gmail или Outlook — это займёт минуту.")}</span>
      </span>
      <Button type="button" onClick={onSetup} data-testid="notify-prompt-setup" className="[--fill:#4a2fb8] [--fill-fg:#fff]">
        {t("Настроить")}
      </Button>
      <button
        type="button"
        aria-label={t("Не сейчас")}
        onClick={() => {
          dismissPrompt();
          setShow(false);
        }}
        className="text-muted-foreground transition-colors hover:text-foreground"
        data-testid="notify-prompt-dismiss"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
