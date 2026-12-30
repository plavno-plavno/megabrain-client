"use client";

import { lazy, Suspense, Activity, createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, Heart, LockKeyhole, PawPrint, Sparkles, Volume2, VolumeX } from "lucide-react";
import type { LockView } from "../../src/shared/ui";
import { api, approvalApi } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { useLightTheme } from "@/lib/appearance";
import { ClientVersion, VideoWordmark } from "./ui/wordmark";

const LockContext = createContext<{ configured: boolean; setup: () => void } | null>(null);

export function LockControl({ settings = false }: { settings?: boolean }) {
  const ctx = useContext(LockContext);
  const t = useT();
  if (!ctx || api()?.capabilities?.localLock === false) return null;
  const label = settings || !ctx.configured ? t("Автоблокировка") : t("Заблокировать");
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      data-testid={settings ? "lock-settings" : "lock-now"}
      onClick={settings || !ctx.configured ? ctx.setup : () => void api()?.lockNow()}
      className={settings ? "flex w-full items-center gap-2 rounded-xl border border-input p-3 text-sm hover:bg-accent" : "rounded-full p-2 text-muted-foreground hover:bg-accent"}
    >
      <LockKeyhole className="size-4" />
      {settings && label}
    </button>
  );
}

// Cel durations in milliseconds. A single stroke runs the whole sleepy blink.
const sleep: [number, number][] = [[0, 550], [1, 420], [2, 410], [3, 460], [2, 410], [1, 420]];
const peek: [number, number][] = [[4, 285], [5, 170], [6, 185], [7, 375], [8, 420], [7, 155], [6, 115], [9, 145], [10, 160], [11, 200]];
const smile: [number, number][] = [[12, 180], [13, 160], [14, 155], [15, 260], [14, 155], [13, 160]];
const settle: [number, number][] = [[12, 250], [11, 180], [10, 165], [4, 250], [3, 400], [2, 380], [1, 380]];
const cels = Array.from({ length: 16 }, (_, i) => i);
const muteKey = "noli-purr-muted";

function PetNoli() {
  const t = useT();
  const [pose, setPose] = useState(0);
  const [purring, setPurring] = useState(false);
  const [muted, setMuted] = useState(() => localStorage.getItem(muteKey) === "1");
  const sound = useRef<HTMLAudioElement>(null);
  const lastStroke = useRef(0);

  useEffect(() => {
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    let timer: ReturnType<typeof setTimeout>;
    let sequence = sleep;
    let index = 0;
    const step = () => {
      if (index === sequence.length) {
        if (sequence === peek) sequence = smile;
        else if (sequence === smile && performance.now() - lastStroke.current > 550) {
          setPurring(false);
          return;
        } else if (sequence === settle) sequence = sleep;
        index = 0;
      }
      const [frame, duration] = sequence[index++]!;
      setPose(motion?.matches ? (sequence === sleep || sequence === settle ? 0 : 12) : frame);
      if (sequence !== sleep || !motion?.matches) timer = setTimeout(step, duration);
    };
    const start = () => {
      clearTimeout(timer);
      sequence = purring ? peek : lastStroke.current ? settle : sleep;
      index = 0;
      step();
    };
    start();
    motion?.addEventListener("change", start);
    return () => {
      clearTimeout(timer);
      motion?.removeEventListener("change", start);
    };
  }, [purring]);

  useEffect(() => {
    const audio = sound.current!;
    return () => audio.pause();
  }, []);
  useEffect(() => {
    const audio = sound.current!;
    const target = purring && !muted ? 0.7 : 0;
    const from = audio.volume;
    const started = performance.now();
    const ramp = setInterval(() => {
      const progress = Math.min(1, (performance.now() - started) / (target ? 320 : 620));
      audio.volume = from + progress * (target - from);
      if (progress === 1) {
        clearInterval(ramp);
        if (!target) audio.pause();
      }
    }, 32);
    return () => clearInterval(ramp);
  }, [muted, purring]);

  const play = () => {
    const audio = sound.current!;
    if (!audio.paused) return;
    audio.volume = purring && !muted ? 0.7 : 0;
    void audio.play().catch(() => {
      // A browser may require a click. The next stroke retries playback.
    });
  };
  const pet = () => {
    lastStroke.current = performance.now();
    if (!muted) play();
    setPurring(true);
  };
  const toggle = () => {
    if (muted && purring) play();
    localStorage.setItem(muteKey, muted ? "0" : "1");
    setMuted(!muted);
  };
  const label = muted ? t("Включить урчание") : t("Выключить урчание");
  return (
    <div className="flex flex-col items-center gap-2">
      <audio ref={sound} loop preload="auto" src="/media/noli-purr.mp3" />
      <button
        type="button"
        data-testid="pet-noli"
        data-pose={pose}
        aria-label={t("Погладить Нолика")}
        onPointerMove={pet}
        onClick={pet}
        className="relative isolate grid size-[min(49.4vw,61.1vh,28.6rem)] touch-none place-items-center rounded-full select-none focus-visible:outline-2 focus-visible:outline-brand"
      >
        <span className="absolute inset-[5%] -z-10 rounded-full bg-[#e3ddff] dark:bg-[#28203f]" />
        <Sparkles className="absolute start-[13%] top-[16%] size-[9%] text-[#9570f5]" />
        <PawPrint className="absolute end-[16%] bottom-[7%] size-[8%] rotate-12 text-[#9570f5]" />
        {cels.map((n) => (
          <img key={n} alt="" draggable={false} src={`/media/noli-sleep-${n}.webp`} className={`absolute w-[94%] ${pose === n ? "" : "invisible"}`} />
        ))}
        {purring && (
          <span aria-hidden="true" className="absolute end-[17%] top-[11%] text-pink-500">
            <Heart className="noli-heart size-9 fill-current" />
          </span>
        )}
      </button>
      <div className="relative flex min-w-48 items-center justify-center text-sm font-medium text-muted-foreground">
        <span data-testid="pet-response">{purring ? t("Мур-р-р…") : t("Погладьте Нолика мышкой")}</span>
        <button type="button" title={label} aria-label={label} onClick={toggle} data-testid="pet-sound" className="absolute start-full ms-1 rounded-full p-2 hover:bg-accent">
          {muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}
        </button>
      </div>
    </div>
  );
}

const field = "h-12 w-full rounded-xl border border-input bg-background px-4 text-base outline-none focus:ring-2 focus:ring-ring";

function LockScreen({ state, cancel }: { state: LockView; cancel: () => void }) {
  const t = useT();
  useLightTheme();
  const [minutes, setMinutes] = useState(state.minutes);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const setup = !state.locked;
  const wait = Math.max(0, Math.ceil((state.retryAt - now) / 1000));
  useEffect(() => {
    if (!state.retryAt) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [state.retryAt]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy || wait) return;
    const data = new FormData(e.currentTarget);
    const password = String(data.get("password") ?? "");
    const next = String(data.get("next") ?? "");
    if (setup && minutes && next !== data.get("confirm")) return setError(t("Пароли не совпадают"));
    setBusy(true);
    setError("");
    try {
      const ok = setup ? await api()?.setLock(password, next, minutes) : await api()?.unlock(password);
      if (ok && setup) cancel();
      if (!ok) setError(t("Проверьте пароль"));
    } catch {
      setError(t("Не удалось сохранить изменения."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="noli-lock flex h-screen flex-col overflow-y-auto bg-background px-8 py-6 text-foreground" data-testid={setup ? "lock-setup" : "lock-screen"}>
      <div className="flex items-center gap-2">
        <VideoWordmark compact />
        <ClientVersion />
      </div>
      <div className="mx-auto my-auto flex w-full max-w-[58rem] flex-col items-center justify-around gap-8 py-8 md:flex-row lg:gap-14">
        <PetNoli />
        <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-4">
          <LockKeyhole className="size-7 text-brand" />
          <h1 className="text-3xl font-bold tracking-tight">{setup ? t("Автоблокировка") : t("Рабочее место заблокировано")}</h1>
          {setup && (
            <>
              <p className="text-sm text-muted-foreground">{t("Задайте отдельный пароль для Meridian0 на этом устройстве.")}</p>
              <label className="flex flex-col gap-1.5 text-sm">
                {t("После бездействия")}
                <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className={field} data-testid="lock-delay">
                  {[1, 5, 15, 30].map((n) => (
                    <option key={n} value={n}>
                      {t("{n} мин", { n })}
                    </option>
                  ))}
                  {state.configured && <option value={0}>{t("Отключить")}</option>}
                </select>
              </label>
            </>
          )}
          {state.configured && (
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              {t("Локальный пароль")}
              <input className={field} data-testid="lock-password" name="password" type="password" required maxLength={256} autoFocus autoComplete="off" />
            </label>
          )}
          {setup && minutes > 0 && (
            <>
              <input
                type="password"
                name="next"
                aria-label={t("Новый пароль")}
                placeholder={t("Новый пароль, от 8 символов")}
                className={field}
                required={!state.configured}
                minLength={8}
                maxLength={256}
                autoComplete="new-password"
              />
              <input
                type="password"
                name="confirm"
                aria-label={t("Повторите пароль")}
                placeholder={t("Повторите пароль")}
                className={field}
                required={!state.configured}
                maxLength={256}
                autoComplete="new-password"
              />
            </>
          )}
          {(error || wait > 0) && (
            <p role="alert" className="text-sm text-danger">
              {wait ? t("Повторите через {n} с", { n: wait }) : error}
            </p>
          )}
          {(setup || state.configured) && (
            <button
              type="submit"
              disabled={busy || wait > 0}
              data-testid="lock-submit"
              className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary px-5 font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {setup ? t("Сохранить") : t("Разблокировать")} <ArrowRight className="size-4 rtl:-scale-x-100" />
            </button>
          )}
          <button type="button" className="self-start text-sm text-muted-foreground hover:underline" onClick={setup ? cancel : () => void api()?.logout()}>
            {setup ? t("Отмена") : t("Выйти из аккаунта")}
          </button>
        </form>
      </div>
    </main>
  );
}

const Approval = lazy(() => import("./approval").then(m => ({ default: m.ApprovalScreen })));

function EmbeddedApprovals() {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const queue = approvalApi();
    if (!queue) return;
    const sync = () => void queue.current().then(v => setActive(!!v));
    sync();
    return queue.onChange(sync);
  }, []);
  return active ? <Suspense fallback={null}><section className="fixed inset-0 z-50"><Approval /></section></Suspense> : null;
}

export function LockGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LockView>();
  const [setup, setSetup] = useState(false);
  const [sessionKey, setSessionKey] = useState(0);
  useEffect(() => {
    const client = api();
    if (!client?.lockState) return;
    let live = true;
    let updated = false;
    const off = client.onLock((value) => {
      updated = true;
      if (value.signedIn === false) setSessionKey((n) => n + 1);
      setState(value);
      if (value.locked || !value.configured) setSetup(false);
    });
    void client.lockState().then((value) => {
      if (live && !updated) setState(value);
    });
    return () => {
      live = false;
      off();
    };
  }, []);
  if (!state) return null;
  const hide = state.locked || setup;
  return (
    <LockContext.Provider value={{ configured: state.configured, setup: () => setSetup(true) }}>
      <Activity key={sessionKey} mode={hide ? "hidden" : "visible"}>
        {children}
      </Activity>
      {!hide && api()?.capabilities?.embeddedApprovals && <EmbeddedApprovals />}
      {hide && <LockScreen key={String(state.locked)} state={state} cancel={() => setSetup(false)} />}
    </LockContext.Provider>
  );
}
