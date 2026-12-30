"use client";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
const QRCodeSVG = lazy(() => import("qrcode.react").then((module) => ({ default: module.QRCodeSVG })));

type Mode = "account" | "bot";
type Source = { unavailable?: boolean; id: string; chat: string; mode: Mode; state: string; days: number; lastSync?: string; until?: string; media: string[] };
type Catalog = { locked?: boolean; policy: Record<Mode, boolean>; sources: Source[] };
type Session = { id: string; expires: number; historyDays?: number; link?: string };
type Status = { stage: string; error?: string; title?: string; chat?: number; link?: string };
type Chat = { id: number; title: string };
type Media = { kind: string; name: string; mime: string; data?: string };
type Fragment = { title: string; text: string; link?: string; media?: Media };
const mediaLabels: Record<string, string> = { image: "Фото и OCR", document: "Документы", voice: "Голосовые" };
const states: Record<string, string> = { pending: "Ожидает разрешения", active: "Синхронизация включена", paused: "На паузе", revoked: "Доступ отозван" };
const button = "rounded-lg border border-border px-3 py-1.5 hover:bg-muted disabled:opacity-50";
const field = "rounded-md border border-border bg-background px-2 py-1.5";
async function request<T>(space: string | undefined, op: string, args: object = {}) {
  const send = api()?.connectors;
  if (!send) throw new Error("unavailable");
  return (await send({ op, ...args }, space)) as T;
}
function toggle<T>(list: T[], item: T) {
  return list.includes(item) ? list.filter((v) => v !== item) : [...list, item];
}
function Wizard({ space, mode, done }: { space?: string; mode: Mode; done: () => void }) {
  const [session, setSession] = useState<Session>();
  const [status, setStatus] = useState<Status>({ stage: "starting" });
  const [media, setMedia] = useState<string[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [chats, setChats] = useState<Chat[]>([]);
  const [archive, setArchive] = useState(false);
  const [days, setDays] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const completed = useRef(false);
  useEffect(() => {
    let closed = false;
    let current: Session | undefined;
    let timer: number | undefined;
    const cancel = (id: string) => void request(space, "cancel", { id }).catch(() => {});
    async function start() {
      try {
        current = await request<Session>(space, "begin", { mode });
        const { id, expires } = current;
        if (closed) {
          cancel(id);
          return;
        }
        setSession(current);
        const poll = async () => {
          try {
            if (Date.now() >= expires) throw new Error("expired");
            const next = await request<Status>(space, "status", { id });
            if (closed) return;
            setStatus(next);
            if (!["ready", "confirm", "failed", "closed"].includes(next.stage)) timer = window.setTimeout(() => void poll(), 1700);
          } catch {
            if (!closed) setStatus({ stage: "failed" });
          }
        };
        await poll();
      } catch {
        if (!closed) setStatus({ stage: "failed" });
      }
    }
    void start();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      if (current && !completed.current) cancel(current.id);
    };
  }, [mode, space]);
  const ready = status.stage === "ready";
  useEffect(() => {
    if (!ready || !session) return;
    let closed = false;
    setChats([]);
    setError(false);
    void request<{ chats: Chat[] }>(space, "chats", { id: session.id, archive, limit: 1000 }).then(
      (r) => {
        if (!closed) setChats(r.chats);
      },
      () => {
        if (!closed) setError(true);
      },
    );
    return () => {
      closed = true;
    };
  }, [ready, session, archive, space]);
  async function submit(op: string, params: object) {
    if (!session || busy) return;
    setBusy(true);
    setError(false);
    try {
      await request(space, op, { id: session.id, ...params });
      if (op !== "password") {
        completed.current = true;
        done();
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <strong>{mode === "account" ? "Аккаунт Telegram" : "Бот в группе"}</strong>
        <button className={button} disabled={busy} onClick={done}>
          Отмена
        </button>
      </div>
      {mode === "bot" && (
        <p>Бот получает только новые сообщения. Telegram может не передать удаления и пропустить сообщения при долгом отключении. Удалить копии можно в Meridian.</p>
      )}
      {status.stage === "starting" && <p>Подключаемся…</p>}
      {status.stage === "qr" && status.link && (
        <div className="flex items-center gap-4">
          <Suspense fallback={<div className="size-44 shrink-0" />}><QRCodeSVG value={status.link} size={176} marginSize={4} /></Suspense>
          <p>Откройте Telegram на телефоне. В настройках выберите «Устройства» → «Подключить устройство». Сканируйте код только со своего телефона.</p>
        </div>
      )}
      {status.stage === "password" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const input = e.currentTarget.elements.namedItem("password") as HTMLInputElement;
            const password = input.value;
            input.value = "";
            void submit("password", { password });
          }}
        >
          <input className={field} type="password" name="password" autoComplete="off" required maxLength={512} placeholder="Облачный пароль Telegram" />
          <button className={button} disabled={busy}>
            Продолжить
          </button>
        </form>
      )}
      {status.stage === "waiting" && session?.link?.startsWith("https://t.me/") && (
        <>
          <p>Добавьте бота в группу, которой вы управляете. Для чтения новых сообщений боту нужен доступ к ним. История не загружается.</p>
          <button className={button} onClick={() => void api()?.openLink(session.link!)}>
            Добавить в Telegram
          </button>
        </>
      )}
      {["failed", "closed"].includes(status.stage) && (
        <p role="alert">
          {status.error === "group_access_denied"
            ? "Проверьте права администратора и доступ бота к сообщениям группы."
            : "Подключение не удалось или истёк срок входа. Отмените и начните заново."}
        </p>
      )}
      {ready && (
        <>
          <div className="flex gap-3">
            <button className={button} onClick={() => setArchive(!archive)}>
              {archive ? "Показать основные" : "Показать архив"}
            </button>
            Выбрано {selected.length} из 50
          </div>
          <div className="max-h-36 overflow-y-auto">
            {chats.map((c) => (
              <label key={c.id} className="block py-1">
                <input
                  type="checkbox"
                  disabled={selected.length >= 50 && !selected.includes(c.id)}
                  checked={selected.includes(c.id)}
                  onChange={() => setSelected(toggle(selected, c.id))}
                />{" "}
                {c.title} · {c.id}
              </label>
            ))}
          </div>
          <label>
            Дней истории, 0 — только новые сообщения{" "}
            <input
              type="number"
              className={field}
              min={0}
              max={session?.historyDays ?? 0}
              value={days}
              onChange={(e) => setDays(Math.max(0, Math.min(session?.historyDays ?? 0, Math.floor(Number(e.target.value)))))}
            />{" "}
            из {session?.historyDays ?? 0}
          </label>
        </>
      )}
      {status.stage === "confirm" && (
        <p>
          Подтвердите группу «{status.title}» ({status.chat}). Бот будет видеть новые сообщения группы.
        </p>
      )}
      {(ready || status.stage === "confirm") && (
        <>
          <p>
            Сообщения будут доступны {space ? "участникам этого пространства" : "в личном контексте"}. Сервер продолжит синхронизацию при выключенном компьютере после одобрения в
            Cortex.
          </p>
          <div className="flex flex-wrap gap-3">
            {Object.entries(mediaLabels).map(([key, label]) => (
              <label key={key}>
                <input type="checkbox" checked={media.includes(key)} onChange={() => setMedia(toggle(media, key))} /> {label}
              </label>
            ))}
          </div>
          <button
            className={button}
            disabled={busy || (ready && (!selected.length || days < 0 || !Number.isInteger(days) || days > (session?.historyDays ?? 0)))}
            onClick={() => void (ready ? submit("select", { chats: selected, days, media }) : submit("confirm", { chat: status.chat, media }))}
          >
            Подтвердить подключение
          </button>
        </>
      )}
      {error && <p role="alert">Не удалось выполнить запрос. Проверьте данные и права доступа.</p>}
    </div>
  );
}
function Manager({ space }: { space?: string }) {
  const [catalog, setCatalog] = useState<Catalog>();
  const [mode, setMode] = useState<Mode>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let closed = false;
    if (mode) return;
    void request<Catalog>(space, "list").then(
      (c) => {
        if (!closed) {
          setCatalog(c);
          setError(false);
        }
      },
      () => {
        if (!closed) setError(true);
      },
    );
    return () => {
      closed = true;
    };
  }, [space, mode, revision]);
  async function action(op: string, id: string) {
    if (["delete", "revoke"].includes(op) && confirm !== op + id) {
      setConfirm(op + id);
      return;
    }
    setBusy(true);
    try {
      await request(space, op, { id });
      refresh((n) => n + 1);
    } catch {
      setError(true);
    } finally {
      setConfirm("");
      setBusy(false);
    }
  }
  if (mode) return <Wizard space={space} mode={mode} done={() => setMode(undefined)} />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={!catalog?.policy.account} onClick={() => setMode("account")}>
          Аккаунт по QR
        </button>
        <button className={button} disabled={!catalog?.policy.bot} onClick={() => setMode("bot")}>
          Бот в группе
        </button>
        <button className={button} onClick={() => refresh((n) => n + 1)}>
          Обновить
        </button>
      </div>
      {error && <p role="alert">Сервис Telegram недоступен или нет прав.</p>}
      {catalog?.locked && <p role="status">Meridian Connectors доступен. Подключение реальных чатов заблокировано до допуска к пилоту.</p>}
      {catalog && !catalog.locked && (!catalog.policy.account || !catalog.policy.bot) && <p>Недоступные способы отключены администратором.</p>}
      {catalog?.sources.map((s) => (
        <div key={s.id} className="space-y-2 border-t border-border pt-2">
          <strong>
            {s.mode === "bot" ? "Бот" : "Аккаунт"} · {s.chat} · {s.unavailable ? "Соединение прервано, повторяем попытку" : states[s.state]}
          </strong>
          <p>
            {s.days ? "История за " + s.days + " дн." : "Только новые сообщения"} · {s.media.map((k) => mediaLabels[k]).join(", ") || "Только текст"}
          </p>
          {s.mode === "bot" && <p>Бот может пропускать удаления. Команда «Удалить» очищает данные этого подключения в Meridian.</p>}
          {s.unavailable && <p>Проверьте устройство Telegram и настройки подключения. Если сеанс завершён, отзовите доступ и войдите заново.</p>}
          {s.lastSync && <p>Синхронизировано {new Date(s.lastSync).toLocaleString()}</p>}
          {s.until && <p>Доступ до {new Date(s.until).toLocaleString()}</p>}
          <div className="flex flex-wrap gap-2">
            {Object.entries({
              ...(s.state === "active" ? { pause: "Пауза" } : s.state === "paused" ? { resume: "Возобновить" } : {}),
              ...(s.state !== "revoked" ? { revoke: "Отозвать доступ" } : {}),
              delete: "Удалить",
            }).map(([op, label]) => (
              <button className={button} disabled={busy} key={op} onClick={() => void action(op, s.id)}>
                {confirm === op + s.id ? "Подтвердить · " : ""}
                {label}
              </button>
            ))}
            {confirm.endsWith(s.id) && (
              <button className={button} onClick={() => setConfirm("")}>
                Отмена
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
export function TelegramSources({ space }: { space?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="max-h-[55%] shrink-0 overflow-y-auto border-b border-border px-4 py-1.5 text-xs">
      <button type="button" className="font-medium text-muted-foreground hover:text-foreground" aria-expanded={open} onClick={() => setOpen(!open)}>
        Telegram · {open ? "Свернуть" : space ? "Источники пространства" : "Личные источники"}
      </button>
      {open && (
        <div className="py-3">
          <Manager space={space} />
        </div>
      )}
    </section>
  );
}
export function TelegramFragment({ citation, space, onClose }: { citation: { sourceId: string; versionId?: string }; space?: string; onClose: () => void }) {
  const [data, setData] = useState<Fragment | null>();
  const { sourceId, versionId } = citation;
  useEffect(() => {
    let closed = false;
    const load = () =>
      void request<Fragment>(space, "fragment", { sourceId, versionId }).then(
        (f) => {
          if (!closed) setData(f);
        },
        () => {
          if (!closed) setData(null);
        },
      );
    load();
    const timer = window.setInterval(load, 30000);
    return () => {
      closed = true;
      window.clearInterval(timer);
    };
  }, [sourceId, versionId, space]);
  const media = data?.media;
  return (
    <aside data-testid="telegram-preview" className="w-[60%] min-w-0 shrink-0 overflow-y-auto border-l border-border bg-background p-5 text-sm">
      <header className="mb-4 flex items-center justify-between gap-2">
        <strong>{data?.title ?? "Telegram"}</strong>
        <button className={button} onClick={onClose}>
          Закрыть
        </button>
      </header>
      {data === null ? (
        <p>Сообщение недоступно или изменилось.</p>
      ) : !data ? (
        <p>Загрузка…</p>
      ) : (
        <>
          {media && <h3 className="mb-3 break-all font-medium">{media.name}</h3>}
          {media?.data && media.kind === "image" && ["image/png", "image/jpeg"].includes(media.mime) && (
            <img className="max-w-full" alt={media.name} src={"data:" + media.mime + ";base64," + media.data} />
          )}
          {media?.data && media.kind === "voice" && media.mime === "audio/ogg" && <audio controls src={"data:audio/ogg;base64," + media.data} />}
          <div className="my-4 whitespace-pre-wrap break-words">{data.text}</div>
          {data.link?.startsWith("https://t.me/") && (
            <button className={button} onClick={() => void api()?.openLink(data.link!)}>
              Открыть в Telegram
            </button>
          )}
        </>
      )}
    </aside>
  );
}
