"use client";

import { useEffect, useState, useCallback } from "react";
import { Share2, X, Copy, Download, ChevronDown } from "lucide-react";
import type { ShareCommand, ShareResponse, ShareRow } from "../../src/shared/file-sharing";
import type { DirectContact } from "../../src/shared/direct";
import { api } from "@/lib/api";
import { useT, type T } from "@/lib/i18n";
import { Button } from "@/components/ui/button";

type Target = { path: string; spaceId?: string };
const changed = () => window.dispatchEvent(new Event("shares-changed"));
const field = "min-w-0 rounded-xl border border-border bg-background px-3 py-2 text-sm";
const failure = (t: T, code?: string) =>
  code === "file_changed"
    ? t("Файл изменился. Откройте его заново.")
    : code === "file_too_large"
      ? t("Максимальный размер — 25 МБ")
      : code === "slow_down"
        ? t("Повторите попытку позже")
        : t("Доступ закрыт или файл недоступен");
export function ShareButton({ path, spaceId }: Target) {
  const t = useT();
  return (
    <button
      type="button"
      className="relative z-10 shrink-0 rounded-full p-2 text-muted-foreground hover:bg-accent hover:text-foreground"
      data-testid="share-file"
      title={t("Поделиться")}
      aria-label={t("Поделиться")}
      onClick={() => window.dispatchEvent(new CustomEvent("share-file", { detail: { path, spaceId } }))}
    >
      <Share2 className="size-4" />
    </button>
  );
}

function LinkBox({ url }: { url: string }) {
  const t = useT(),
    [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <input readOnly className={field + " w-full"} value={url} onFocus={(e) => e.target.select()} />
      <Button
        variant="outline"
        onClick={() =>
          void navigator.clipboard
            .writeText(url)
            .then(() => setCopied(true))
            .catch(() => setCopied(false))
        }
      >
        <Copy className="size-4" />
        {copied ? t("Скопировано") : t("Скопировать")}
      </Button>
    </div>
  );
}

export function ShareComposer() {
  const [target, setTarget] = useState<Target>();
  useEffect(() => {
    const start = (e: Event) => setTarget((e as CustomEvent<Target>).detail);
    window.addEventListener("share-file", start);
    return () => window.removeEventListener("share-file", start);
  }, []);
  return target ? <Form key={JSON.stringify(target)} target={target} close={() => setTarget(undefined)} /> : null;
}

function Form({ target, close }: { target: Target; close: () => void }) {
  const t = useT();
  const [data, setData] = useState<ShareResponse>(),
    [people, setPeople] = useState<DirectContact[]>([]);
  const [mode, setMode] = useState<ShareRow["mode"]>("internal"),
    [recipient, setRecipient] = useState(""),
    [email, setEmail] = useState(""),
    [text, setText] = useState("");
  const [days, setDays] = useState(0),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [done, setDone] = useState(false),
    [url, setUrl] = useState("");
  useEffect(() => {
    let alive = true;
    void api()
      ?.fileShares({ op: "describe", ...target })
      .then((r) => {
        if (alive) {
          if (r.ok) {
            setData(r.value);
            if (r.value.policy?.external && r.value.file?.sensitivity !== "confidential") {
              setMode("email");
              setDays(Math.min(7, r.value.policy.maxDays));
            }
          } else setMessage(failure(t, r.error.code));
        }
      })
      .catch(() => {
        if (alive) setMessage(failure(t));
      });
    void api()
      ?.direct?.({ op: "list", directory: true })
      .then((r) => {
        if (alive && r.ok) setPeople(r.value.peers);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [target, t]);
  const f = data?.file,
    p = data?.policy;
  const external = !!p?.external && f?.sensitivity !== "confidential";
  const link = external && p?.links && f?.sensitivity === "public" && !p.domains.length;
  const review = data?.editor && (mode !== "internal" || f?.sensitivity === "confidential");
  async function submit() {
    if (!f || busy) return;
    setBusy(true);
    try {
      const r = await api()?.fileShares({
        op: "create",
        ...target,
        fileId: f.fileId,
        mode,
        recipient: mode === "internal" ? Number(recipient) : undefined,
        email: mode !== "internal" && email.trim() ? email.trim() : undefined,
        message: text,
        days: days || undefined,
      });
      if (!r?.ok) {
        setMessage(failure(t, r?.error.code));
        return;
      }
      setUrl(r.value.url ?? "");
      setDone(true);
      changed();
      setMessage(
        r.value.state === "pending"
          ? t("Отправлено владельцу на согласование")
          : r.value.delivery === "failed"
            ? t("Письмо не отправлено. Повторите отправку в разделе «Я поделился».")
            : t("Доступ предоставлен"),
      );
    } catch {
      setMessage(failure(t));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="max-h-[55vh] shrink-0 overflow-y-auto border-b border-border bg-card p-4" data-testid="share-composer">
      <div className="mx-auto max-w-3xl space-y-3">
        <div className="flex items-center gap-3 text-sm">
          <Share2 className="size-4 text-brand" />
          <strong className="flex-1 truncate">
            {t("Поделиться")} · {target.path.split("/").at(-1)}
          </strong>
          <button aria-label={t("Закрыть")} onClick={close}>
            <X className="size-4" />
          </button>
        </div>
        {f && p && !done && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <p className="text-xs text-muted-foreground">
              {t("Только текущая версия, без доступа к пространству")} · {Math.ceil(f.size / 1024)} KB · {f.sensitivity} · {f.sha256.slice(0, 10)}
            </p>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label={t("Доступ")}
                className={field}
                value={mode}
                onChange={(e) => {
                  const v = e.target.value as ShareRow["mode"];
                  setMode(v);
                  setDays(v === "internal" ? 0 : Math.min(v === "email" ? 7 : 3, p.maxDays));
                  setMessage("");
                }}
              >
                <option value="internal">{t("Сотрудник")}</option>
                <option value="email" disabled={!external}>
                  {t("Email с кодом")}
                </option>
                <option value="link" disabled={!link}>
                  {t("Все, у кого есть ссылка")}
                </option>
              </select>
              {mode === "internal" ? (
                <select required aria-label={t("Сотрудник")} className={field + " flex-1"} value={recipient} onChange={(e) => setRecipient(e.target.value)}>
                  <option value="">{t("Найти коллегу")}</option>
                  {people
                    .filter((u) => u.name || u.email)
                    .map((u) => (
                      <option key={u.id} value={u.id.slice(5)}>
                        {[u.name, u.email].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                </select>
              ) : (
                <input
                  type="email"
                  aria-label="Email"
                  placeholder={mode === "link" ? t("Email (необязательно)") : "Email"}
                  className={field + " flex-1"}
                  required={mode === "email"}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              )}
              <label className="flex items-center gap-2 text-xs">
                {t("Срок, дней")}
                <input
                  type="number"
                  className={field + " w-20"}
                  min={mode === "internal" ? 0 : 1}
                  max={mode === "internal" ? 365 : p.maxDays}
                  required
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                />
                {days === 0 && t("До отмены")}
              </label>
            </div>
            {mode === "link" && <p className="text-xs text-warning">{t("Ссылку можно переслать. Код не потребуется.")}</p>}
            {!link && <p className="text-xs text-muted-foreground">{t("Ссылки без кода доступны только для публичных файлов, если разрешены администратором.")}</p>}
            <div className="flex flex-wrap items-center gap-2">
              <input className={field + " flex-1"} placeholder={t("Сообщение")} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
              <Button type="submit" disabled={busy}>
                {review ? t("Запросить согласование") : mode === "link" && !email ? t("Создать ссылку") : t("Отправить")}
              </Button>
            </div>
          </form>
        )}
        {url && <LinkBox url={url} />}
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </div>
    </section>
  );
}

function useShares(enabled: boolean, account = "") {
  const [data, setData] = useState<ShareResponse>();
  const [failed, setFailed] = useState(false);
  const reload = useCallback(async () => {
    const client = api();
    if (!client?.fileShares || !enabled) return;
    try {
      const r = await client.fileShares({ op: "list" });
      if (r.ok) {
        setData(r.value);
        setFailed(false);
      } else setFailed(true);
    } catch {
      setFailed(true);
    }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    void reload();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, 30000);
    window.addEventListener("shares-changed", reload);
    return () => {
      clearInterval(timer);
      window.removeEventListener("shares-changed", reload);
    };
  }, [enabled, reload, account]);
  return { data, failed };
}
export function ShareBadge() {
  const { data } = useShares(true);
  const n = data?.rows?.filter((r) => (r.incoming && r.unread) || (r.review && r.state === "pending")).length;
  return n ? <span className="ms-auto rounded-full bg-brand px-1.5 text-[11px] text-white">{n}</span> : null;
}
type Action = Extract<ShareCommand, { op: "action" }>["action"];
export function ShareLists({ preview }: { preview: (value: { name: string; body: React.ReactNode }) => void }) {
  const t = useT(),
    { data, failed } = useShares(true);
  const [open, setOpen] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [url, setUrl] = useState("");
  const rows = data?.rows ?? [];
  async function run(row: ShareRow, action: Action) {
    setBusy(true);
    setMessage("");
    setUrl("");
    try {
      const r = await api()?.fileShares({ op: "action", id: row.id, action, days: action === "extend" ? data?.policy?.maxDays : undefined });
      if (!r?.ok) {
        setMessage(failure(t, r?.error.code));
        return;
      }
      const v = r.value;
      if (v.url) setUrl(v.url);
      if (v.delivery === "failed") setMessage(t("Письмо не отправлено. Повторите отправку в разделе «Я поделился»."));
      if (v.events) setMessage(v.events.map((e) => new Date(e.at).toLocaleString() + " · " + e.kind).join("\n"));
      if (action === "preview" && v.bytes !== undefined) {
        const image = /\.(png|jpeg|jpg|webp|gif)$/i.exec(row.name);
        const src = image ? "data:image/" + image[1]!.toLowerCase().replace("jpg", "jpeg") + ";base64," + v.bytes : "";
        preview({
          name: row.name,
          body: image ? (
            <img alt={row.name} src={src} className="max-w-full" />
          ) : (
            <pre className="whitespace-pre-wrap break-words text-sm">{new TextDecoder().decode(Uint8Array.from(atob(v.bytes), (c) => c.charCodeAt(0)))}</pre>
          ),
        });
      }
      changed();
    } catch {
      setMessage(failure(t));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {(["incoming", "mine", "review"] as const).map((tab) => {
          const count = rows.filter((r) => r[tab] && (tab !== "review" || (!r.mine && (r.state === "pending" || r.state === "active")))).length;
          return (
            <Button
              key={tab}
              variant={open === tab ? "default" : "outline"}
              onClick={() => {
                setOpen(open === tab ? "" : tab);
                setUrl("");
                setMessage("");
              }}
            >
              {tab === "incoming" ? t("Доступно мне") : tab === "mine" ? t("Я поделился") : t("Согласования")} · {count}
              <ChevronDown className="size-3" />
            </Button>
          );
        })}
      </div>
      {open && (
        <div className="max-h-[46vh] space-y-2 overflow-y-auto rounded-xl border border-border p-3 text-sm">
          {url && <LinkBox url={url} />}
          {(message || failed) && (
            <p role="status" className="whitespace-pre-wrap">
              {message || failure(t)}
            </p>
          )}
          {rows
            .filter((r) => (open === "incoming" ? r.incoming : open === "mine" ? r.mine : r.review && !r.mine && (r.state === "pending" || r.state === "active")))
            .map((row) => {
              const active = row.state === "active",
                review = open === "review" && row.state === "pending";
              const button = (action: Action, label: string) => (
                <Button variant="outline" disabled={busy} onClick={() => void run(row, action)}>
                  {action === "download" && <Download className="size-3" />}
                  {label}
                </Button>
              );
              return (
                <div key={row.id} className="flex flex-wrap items-center gap-2 border-b border-border py-2">
                  <div className="min-w-44 flex-1 break-words">
                    <strong>{row.name}</strong> · {Math.ceil(row.size / 1024)} KB
                    <p className="text-xs text-muted-foreground">
                      {row.sender} → {row.target || t("Все, у кого есть ссылка")} · {row.mode} · {row.state} ·{" "}
                      {row.expiresAt ? new Date(row.expiresAt).toLocaleDateString() : t("До отмены")}
                    </p>
                    {row.message && <p>{row.message}</p>}
                    {!row.incoming && (
                      <span className="text-xs">
                        {row.delivery} · {t("Запросы скачивания")} {row.downloads}
                      </span>
                    )}
                  </div>
                  {((row.incoming && active) || review) && (
                    <>
                      {row.size <= 2 * 1024 * 1024 && /\.(txt|md|json|csv|png|jpeg|jpg|webp|gif)$/i.test(row.name) && button("preview", t("Открыть"))}
                      {button("download", t("Скачать"))}
                    </>
                  )}
                  {review && (
                    <>
                      {button("approve", t("Одобрить"))}
                      {button("reject", t("Отклонить"))}
                    </>
                  )}
                  {(row.mine || (open === "review" && active)) && (
                    <>
                      {active && row.mode !== "internal" && row.target && button("resend", t("Отправить повторно"))}
                      {active && row.mode === "link" && button("rotate", t("Заменить ссылку"))}
                      {active && row.mode !== "internal" && row.canExtend && button("extend", t("Продлить"))}
                      {button("history", t("История"))}
                      {(active || row.state === "pending") && button("revoke", t("Отозвать"))}
                    </>
                  )}
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
}
