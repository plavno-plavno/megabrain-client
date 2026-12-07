"use client";

import { useEffect, useReducer, useRef, useState, type FormEvent } from "react";
import { applyDialogEvent, emptyDialog, type DialogState } from "../../src/shared/dialog";
import type { AppStatus, RootView } from "../../src/shared/ui";
import { Button } from "@/components/ui/button";
import { api, type NotificationSettings, type OpEntry, type UiEvent, type UiSnapshot } from "@/lib/api";
import { Markdown } from "@/lib/markdown";
import { cn } from "@/lib/utils";

interface State {
  status: AppStatus | null;
  dialog: DialogState;
  roots: readonly RootView[];
  filesEnabled: boolean;
  error: string | null;
}

type Action = { kind: "snapshot"; s: UiSnapshot } | UiEvent;

function reduce(s: State, a: Action): State {
  switch (a.kind) {
    case "snapshot":
      return { ...s, status: a.s.status, dialog: a.s.dialog, roots: a.s.roots, filesEnabled: a.s.filesEnabled };
    case "status":
      return { ...s, status: a.status };
    case "dialog":
      return { ...s, dialog: applyDialogEvent(s.dialog, a.event) };
    case "dialog.reset":
      return { ...s, dialog: emptyDialog() };
    case "roots":
      return { ...s, roots: a.roots, filesEnabled: a.filesEnabled };
    case "error":
      return { ...s, error: a.message };
  }
}

const CONNECTION: Record<AppStatus["connection"], { text: string; tone: string }> = {
  idle: { text: "Нет соединения", tone: "bg-muted-foreground" },
  connecting: { text: "Подключение…", tone: "bg-amber-500" },
  online: { text: "На связи", tone: "bg-emerald-500" },
  offline: { text: "Нет связи", tone: "bg-red-500" },
  cert_error: { text: "Ошибка сертификата сервера", tone: "bg-red-500" },
  unauthorized: { text: "Сессия недействительна", tone: "bg-red-500" },
};

const TASK_STATUS: Record<string, string> = {
  running: "Выполняется",
  waiting_approval: "Ждёт согласования",
  completed: "Завершена",
  failed: "Ошибка",
  cancelled: "Отменена",
  expired: "Истекла",
  paused: "Приостановлена",
};
const FINAL = new Set(["completed", "failed", "cancelled", "expired"]);

type Screen = "dialog" | "folders" | "log" | "settings";

export function App() {
  const [s, dispatch] = useReducer(reduce, { status: null, dialog: emptyDialog(), roots: [], filesEnabled: true, error: null });
  const [screen, setScreen] = useState<Screen>("dialog");

  useEffect(() => {
    const a = api();
    if (!a) return;
    const off = a.onEvent((e) => dispatch(e));
    void a.getState().then((snap) => dispatch({ kind: "snapshot", s: snap }));
    return off;
  }, []);

  if (!s.status) return null;
  if (s.status.session.state !== "signed_in") return <Login status={s.status} />;

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 border-b border-border px-4 py-2 text-sm">
        <span className="font-semibold">megabrain</span>
        <nav className="flex gap-1">
          {(
            [
              ["dialog", "Диалог"],
              ["folders", "Папки"],
              ["log", "Журнал"],
              ["settings", "Уведомления"],
            ] as const
          ).map(([k, label]) => (
            <Button key={k} variant={screen === k ? "outline" : "ghost"} onClick={() => setScreen(k)} data-testid={`nav-${k}`}>
              {label}
            </Button>
          ))}
        </nav>
        <span className="ml-auto flex items-center gap-2" data-testid="connection" data-state={s.status.connection}>
          <span className={cn("h-2 w-2 rounded-full", CONNECTION[s.status.connection].tone)} />
          {CONNECTION[s.status.connection].text}
        </span>
        <span className="text-muted-foreground">{s.status.session.email}</span>
        <Button variant="ghost" onClick={() => void api()?.logout()} data-testid="logout">
          Выйти
        </Button>
      </header>
      {s.status.session.ephemeral ? <p className="bg-amber-100 px-4 py-1 text-xs text-amber-900">Хранилище ключей недоступно: после перезапуска потребуется войти снова.</p> : null}
      {s.status.policy === null ? <p className="bg-muted px-4 py-1 text-xs text-muted-foreground">Политика устройства не получена: доступ к файлам временно недоступен.</p> : null}
      {s.error ? (
        <p className="bg-red-50 px-4 py-1 text-xs text-red-800" data-testid="error">
          {s.error}
        </p>
      ) : null}
      <div className="min-h-0 flex-1">
        {screen === "dialog" ? <Dialog dialog={s.dialog} /> : null}
        {screen === "folders" ? <Folders roots={s.roots} filesEnabled={s.filesEnabled} allowRoots={s.status.policy?.allowRoots === true} /> : null}
        {screen === "log" ? <OpsLog /> : null}
        {screen === "settings" ? <Settings /> : null}
      </div>
    </div>
  );
}

function Login({ status }: { status: AppStatus }) {
  const [busy, setBusy] = useState(status.session.state === "signing_in");
  const reason = status.session.reason;
  return (
    <main className="flex h-full flex-col items-center justify-center gap-4" data-testid="login">
      <h1 className="text-2xl font-semibold">megabrain</h1>
      <p className="text-sm text-muted-foreground">Вход через единый вход вашей организации</p>
      {reason ? (
        <p className="max-w-md text-center text-sm text-red-700" data-testid="login-reason">
          {reason.message}
        </p>
      ) : null}
      <Button
        disabled={busy}
        data-testid="login-button"
        onClick={() => {
          setBusy(true);
          void api()
            ?.login()
            .finally(() => setBusy(false));
        }}
      >
        {busy ? "Ожидание входа в браузере…" : "Войти"}
      </Button>
    </main>
  );
}

function Dialog({ dialog }: { dialog: DialogState }) {
  const [text, setText] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const openLink = (url: string) => void api()?.openLink(url);
  useEffect(() => {
    // В новых Chromium scrollIntoView возвращает Promise; эффект не должен возвращать его React.
    void end.current?.scrollIntoView?.({ block: "end" });
  }, [dialog.items.length]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t) return;
    setText("");
    void api()?.sendMessage(t);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-3 overflow-y-auto p-4" data-testid="feed">
        {dialog.items.map((it) => {
          switch (it.kind) {
            case "user":
              return (
                <div key={`u-${it.id}`} className="ml-auto max-w-[75%] rounded-lg bg-primary px-3 py-2 text-primary-foreground" data-testid="msg-user" data-status={it.status}>
                  <p className="whitespace-pre-wrap">{it.text}</p>
                  {it.status === "failed" ? (
                    <p className="mt-1 text-xs">
                      Не отправлено.{" "}
                      <button type="button" className="underline" data-testid="retry" onClick={() => void api()?.retryMessage(it.id)}>
                        Повторить
                      </button>
                    </p>
                  ) : null}
                </div>
              );
            case "assistant":
              return (
                <div key={`a-${it.id}`} className="max-w-[85%] rounded-lg bg-muted px-3 py-2" data-testid="msg-assistant" data-final={String(it.final)}>
                  <Markdown text={it.text} openLink={openLink} />
                </div>
              );
            case "tool":
              return (
                <div key={`t-${it.id}`} className="text-xs text-muted-foreground" data-testid="tool" data-outcome={it.outcome ?? "running"}>
                  {it.outcome === undefined ? "⏳" : it.outcome === "ok" ? "✓" : "✗"} {it.summary ?? it.tool}
                  {it.outcome && it.outcome !== "ok" ? ` — ${{ failed: "ошибка", denied: "запрещено", rejected: "отклонено", cancelled: "отменено" }[it.outcome]}` : ""}
                </div>
              );
            case "task": {
              const t = dialog.tasks[it.id];
              if (!t) return null;
              return (
                <div key={`k-${it.id}`} className="flex items-center gap-3 rounded-md border border-border px-3 py-2 text-sm" data-testid="task" data-status={t.status}>
                  <span className="font-medium">{t.title}</span>
                  <span className="text-muted-foreground">{TASK_STATUS[t.status] ?? t.status}</span>
                  {!FINAL.has(t.status) ? (
                    <Button variant="outline" className="ml-auto" data-testid="task-cancel" onClick={() => void api()?.cancelTask(t.taskId)}>
                      Остановить
                    </Button>
                  ) : null}
                </div>
              );
            }
            case "notification":
              return (
                <div key={`n-${it.id}`} className="rounded-md border border-border bg-amber-50 px-3 py-2 text-sm" data-testid="notification">
                  <p className="font-medium">{it.title}</p>
                  <p>{it.body}</p>
                </div>
              );
            case "approval": {
              const a = dialog.approvals[it.id];
              if (!a) return null;
              return (
                <div
                  key={`p-${it.id}`}
                  className="flex items-center gap-3 rounded-md border border-border px-3 py-2 text-sm"
                  data-testid="approval-item"
                  data-outcome={a.outcome ?? "pending"}
                >
                  <span>
                    Согласование: <span className="font-mono">{a.tool}</span>
                  </span>
                  {a.outcome === undefined ? (
                    <Button variant="outline" className="ml-auto" onClick={() => void api()?.openApproval(a.requestId)}>
                      Открыть
                    </Button>
                  ) : (
                    <span className="ml-auto text-muted-foreground">{{ approved: "разрешено", rejected: "отклонено", withdrawn: "снято", expired: "истекло" }[a.outcome]}</span>
                  )}
                </div>
              );
            }
          }
        })}
        <div ref={end} />
      </div>
      <form onSubmit={submit} className="flex gap-2 border-t border-border p-3">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) submit(e);
          }}
          rows={2}
          placeholder="Сообщение…"
          className="flex-1 resize-none rounded-md border border-border bg-background px-3 py-2 text-sm"
          data-testid="input"
        />
        <Button type="submit" data-testid="send">
          Отправить
        </Button>
      </form>
    </div>
  );
}

const DENY_TEXT: Record<string, string> = {
  keys: "ключи SSH и GPG",
  credentials: "учётные данные",
  password_store: "хранилище паролей",
  browser_profile: "профиль браузера",
  system: "системный каталог",
};

function Folders({ roots, filesEnabled, allowRoots }: { roots: readonly RootView[]; filesEnabled: boolean; allowRoots: boolean }) {
  const [msg, setMsg] = useState<string | null>(null);
  const pick = async () => {
    const r = await api()?.pickFolder();
    if (!r) return;
    setMsg(
      r.kind === "denied"
        ? `Эту папку открыть нельзя: ${DENY_TEXT[r.category] ?? "закрытое расположение"}.`
        : r.kind === "policy"
          ? "Открытие папок запрещено политикой устройства."
          : r.kind === "duplicate"
            ? "Эта папка уже открыта."
            : r.kind === "added" && r.warnHome
              ? "Открыта домашняя папка целиком."
              : null,
    );
  };
  return (
    <div className="space-y-4 p-4" data-testid="folders">
      {!allowRoots ? <p className="text-sm text-muted-foreground">Политика устройства не разрешает открывать папки. Обратитесь к администратору.</p> : null}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={filesEnabled} onChange={(e) => void api()?.setFilesEnabled(e.target.checked)} data-testid="files-enabled" />
        Доступ к файлам включён
      </label>
      <ul className="divide-y divide-border rounded-md border border-border">
        {roots.length === 0 ? <li className="p-3 text-sm text-muted-foreground">Открытых папок нет.</li> : null}
        {roots.map((r) => (
          <li key={r.id} className="flex items-center gap-3 p-3 text-sm" data-testid="root" data-available={String(r.available)}>
            <span className="font-medium">{r.name}</span>
            <span className="font-mono text-xs break-all text-muted-foreground">{r.path}</span>
            {!r.available ? <span className="text-xs text-red-700">недоступна</span> : null}
            <Button variant="outline" className="ml-auto" onClick={() => void api()?.closeFolder(r.id)} data-testid="root-close">
              Закрыть
            </Button>
          </li>
        ))}
      </ul>
      <Button disabled={!allowRoots} onClick={() => void pick()} data-testid="root-add">
        Открыть папку…
      </Button>
      {msg ? (
        <p className="text-sm" data-testid="folders-msg">
          {msg}
        </p>
      ) : null}
    </div>
  );
}

function OpsLog() {
  const [items, setItems] = useState<OpEntry[]>([]);
  useEffect(() => {
    void api()?.listOperations().then(setItems);
  }, []);
  return (
    <div className="h-full overflow-y-auto p-4" data-testid="opslog">
      <table className="w-full text-left text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <th className="p-1">Время</th>
            <th className="p-1">Инструмент</th>
            <th className="p-1">Путь</th>
            <th className="p-1">Итог</th>
            <th className="p-1">Длительность</th>
          </tr>
        </thead>
        <tbody>
          {items.map((e) => (
            <tr key={`${e.callId}-${e.at}`} className="border-t border-border" data-testid="op">
              <td className="p-1">{new Date(e.at).toLocaleString()}</td>
              <td className="p-1 font-mono">{e.tool}</td>
              <td className="p-1 font-mono break-all">{e.path ?? ""}</td>
              <td className="p-1">{e.outcome === "ok" ? "выполнено" : `отказ: ${e.code ?? ""}`}</td>
              <td className="p-1">{e.durationMs} мс</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Settings() {
  const [s, setS] = useState<NotificationSettings | null>(null);
  const [phone, setPhone] = useState("");
  const [channel, setChannel] = useState<"email" | "whatsapp">("email");
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    void api()
      ?.getNotificationSettings()
      .then((r) => {
        if (r.ok) {
          setS(r.value);
          setPhone(r.value.phone ?? "");
          setChannel(r.value.channel);
        } else setMsg(r.error.message);
      });
  }, []);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await api()?.saveNotificationSettings({ phone: phone.trim() === "" ? null : phone.trim(), channel });
    if (!r) return;
    if (r.ok) {
      setS(r.value);
      setMsg("Сохранено");
    } else setMsg(r.error.message);
  };
  return (
    <form onSubmit={save} className="max-w-md space-y-3 p-4" data-testid="settings">
      <p className="text-sm text-muted-foreground">Куда присылать уведомления, когда приложение закрыто.</p>
      <p className="text-sm">Почта: {s?.email ?? "—"}</p>
      {s ? (
        <p className="text-sm" data-testid="settings-current">
          {s.phone === null ? "Номер не указан: внешние уведомления идут на e-mail." : `Сохранено: ${s.channel === "whatsapp" ? "WhatsApp" : "e-mail"}, номер ${s.phone}`}
        </p>
      ) : null}
      <label className="block text-sm">
        Номер для WhatsApp
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="+375291234567"
          className="mt-1 block w-full rounded-md border border-border px-3 py-1.5"
          data-testid="phone"
        />
      </label>
      <fieldset className="flex gap-4 text-sm">
        <label className="flex items-center gap-1">
          <input type="radio" checked={channel === "email"} onChange={() => setChannel("email")} data-testid="channel-email" /> Почта
        </label>
        <label className="flex items-center gap-1">
          <input type="radio" checked={channel === "whatsapp"} onChange={() => setChannel("whatsapp")} data-testid="channel-whatsapp" /> WhatsApp
        </label>
      </fieldset>
      <Button type="submit" data-testid="settings-save">
        Сохранить
      </Button>
      {msg ? (
        <p className="text-sm" data-testid="settings-msg">
          {msg}
        </p>
      ) : null}
    </form>
  );
}
