"use client";
import { useEffect, useRef, useState } from "react";
import { CodeXml, ChevronDown } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { CodingBoard, CodingTask } from "../../src/shared/coding";

const button = "rounded-md border border-border px-2 py-1 hover:bg-muted disabled:opacity-50";
const field = "min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-foreground";
const names: Record<CodingTask["state"], string> = {
  queued: "В очереди",
  question: "Уточнить",
  running: "Выполняется",
  review: "Проверка",
  declined: "отклонено",
  cancelled: "Отменено",
  failed: "Сбой",
  published: "Опубликовано",
};
async function request<T>(space: string | undefined, action: string, args: object = {}, local = false) {
  const send = api()?.connectors;
  if (!send) throw Error("unavailable");
  return (await send({ op: local ? "coding.local" : "coding", action, ...args }, space)) as T;
}
type Pointer = Pick<CodingTask, "id" | "space" | "thread" | "state">;
let focus: Pointer | undefined;
export function CodingInbox({ compact, open }: { compact: boolean; open: (space: string, thread: string) => void }) {
  const t = useT();
  const [items, set] = useState<Pointer[]>([]);
  const [expanded, toggle] = useState(false);
  useEffect(() => {
    if (!api()?.connectors) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await request<{ tasks: Pointer[] }>(undefined, "inbox");
        if (alive) set(data.tasks ?? []);
      } catch {
        if (alive) set([]);
      }
      if (alive) timer = setTimeout(refresh, 15000);
    }
    void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
      focus = undefined;
    };
  }, []);
  if (!items.length) return null;
  const pick = (item: Pointer) => {
    focus = item;
    open(item.space, item.thread);
    window.dispatchEvent(new Event("coding-focus"));
    toggle(false);
  };
  return (
    <div className="w-full text-xs">
      <button
        type="button"
        title={t("Задачи разработки")}
        className="flex w-full items-center justify-center gap-2 rounded-lg p-2 hover:bg-accent"
        onClick={() => (items.length === 1 || compact ? pick(items[0]!) : toggle(!expanded))}
      >
        <CodeXml className="size-4" />
        {!compact && t("Задачи разработки")}
        <b>{items.length}</b>
      </button>
      {expanded &&
        items.map((x) => (
          <button
            type="button"
            className="block w-full truncate rounded p-2 text-start hover:bg-accent"
            key={x.id}
            onClick={() => pick(x)}
          >
            {t(names[x.state])} · {x.space} / {x.thread}
          </button>
        ))}
    </div>
  );
}

type Run = (action: string, body: Record<string, unknown>, local?: boolean, done?: (data: unknown) => void) => void;
function TaskCard({
  task: x,
  mine,
  local,
  run,
  busy,
}: {
  task: CodingTask;
  mine: string | undefined;
  local: boolean;
  run: Run;
  busy: boolean;
}) {
  const t = useT();
  const [value, set] = useState("");
  const [review, setReview] = useState(false);
  const dev = x.owner === mine;
  const author = x.author === mine;
  const ref = { id: x.id, revision: x.revision };
  const ask = dev && x.state === "queued" && x.discussion.length < 8;
  const answer = author && x.state === "question";
  const publish = dev && local && x.state === "review";
  return (
    <section className="space-y-2 rounded-lg border border-border bg-background p-3">
      <div className="flex flex-wrap justify-between gap-1">
        <strong>
          {x.sender} → {x.recipient} · {x.label}
        </strong>
        <span className="text-info">{t(names[x.state])}</span>
      </div>
      <div className="whitespace-pre-wrap break-words">{x.brief}</div>
      {x.discussion.map((line, i) => (
        <p key={i} className="break-words text-muted-foreground">
          {i % 2 ? x.sender : x.recipient} · {line}
        </p>
      ))}
      {x.result && <div className="whitespace-pre-wrap break-words border-s-2 border-primary ps-2">{x.result}</div>}
      {publish && review && <p>{t("Только вы видите черновик. Проверьте текст перед публикацией в треде.")}</p>}
      {(ask || answer || (publish && review)) && (
        <textarea
          rows={review ? 5 : 1}
          className={field + " w-full"}
          value={value}
          maxLength={review ? 2400 : 500}
          placeholder={t(ask ? "Уточнить" : answer ? "Ответить" : "Результат")}
          onChange={(e) => set(e.target.value)}
        />
      )}
      <fieldset className="flex flex-wrap gap-1" disabled={busy}>
        {ask && value.trim() && (
          <button className={button} type="button" onClick={() => run("ask", { ...ref, text: value })}>
            {t("Уточнить")}
          </button>
        )}
        {answer && (
          <button className={button} type="button" disabled={!value.trim()} onClick={() => run("answer", { ...ref, text: value })}>
            {t("Ответить")}
          </button>
        )}
        {dev && x.state === "queued" && local && (
          <button className={button} type="button" onClick={() => run("run", ref, true)}>
            {t("Запустить")} Codex
          </button>
        )}
        {dev && x.state === "queued" && (
          <button className={button} type="button" onClick={() => run("decline", ref)}>
            {t("Отклонить")}
          </button>
        )}
        {publish &&
          (!review ? (
            <button
              type="button"
              className={button}
              onClick={() =>
                run("draft", ref, true, (data) => {
                  set(String(data).slice(0, 2400));
                  setReview(true);
                })
              }
            >
              {t("Проверить результат")}
            </button>
          ) : (
            <button type="button" className={button} disabled={!value.trim()} onClick={() => run("publish", { ...ref, text: value })}>
              {t("Опубликовать")}
            </button>
          ))}
        {local && ["review", "published", "failed"].includes(x.state) && (
          <button type="button" className={button} onClick={() => run("reveal", ref, true)}>
            {t("Открыть папку")}
          </button>
        )}
        {(author || dev) && ["queued", "question", "running", "review"].includes(x.state) && (
          <button className={button} type="button" onClick={() => run("cancel", ref)}>
            {t("Отменить поручение")}
          </button>
        )}
      </fieldset>
    </section>
  );
}

type Props = { space: string; thread: string; mine: string | undefined; input: string; trigger: number; clear: () => void };
export function CodingPanel({ space, thread, mine, input, trigger, clear }: Props) {
  const t = useT();
  const [board, set] = useState<CodingBoard>();
  const [open, toggle] = useState(false);
  const [target, select] = useState("");
  const [label, name] = useState("");
  const [brief, edit] = useState("");
  const [busy, wait] = useState(false);
  const [error, warn] = useState(false);
  const [selected, choose] = useState("");
  const [nonce, update] = useState(0);
  const last = useRef({ key: "", id: "" });
  const desktop = api()?.capabilities?.localFiles !== false;
  useEffect(() => {
    function show() {
      if (focus?.space === space && focus.thread === thread) {
        choose(focus.id);
        focus = undefined;
        toggle(true);
        update((n) => n + 1);
      }
    }
    show();
    window.addEventListener("coding-focus", show);
    return () => window.removeEventListener("coding-focus", show);
  }, [space, thread]);
  useEffect(() => {
    if (trigger) {
      toggle(true);
      edit(input);
      warn(false);
    }
  }, [trigger]);
  useEffect(() => {
    if (!api()?.connectors) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const data = await request<CodingBoard>(space, "list", { thread });
        if (alive && data?.projects && data.tasks) set(data);
      } catch {
        if (alive) {
          set(undefined);
          if (open) warn(true);
        }
      }
      if (alive) timer = setTimeout(refresh, open ? 5000 : 30000);
    }
    void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [space, thread, nonce, open]);
  const run: Run = (action, args, local, done) => {
    if (busy) return;
    wait(true);
    warn(false);
    void request(space, action, { ...args, thread }, local)
      .then((data) => {
        if (data !== false) done?.(data);
      })
      .catch(() => warn(true))
      .finally(() => {
        wait(false);
        update((n) => n + 1);
      });
  };
  const create = () => {
    const key = JSON.stringify([target, brief]);
    if (last.current.key !== key) last.current = { key, id: crypto.randomUUID() };
    run("create", { request: last.current.id, project: target, brief: brief.trim() }, false, () => {
      last.current = { key: "", id: "" };
      edit("");
      choose("");
      if (trigger && brief === input) clear();
    });
  };
  if (!api()?.connectors) return null;
  const tasks = [...(board?.tasks ?? [])].sort((a, b) => Number(b.id === selected) - Number(a.id === selected));
  return (
    <div
      className="mb-1 text-xs"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter" && e.target instanceof HTMLInputElement) e.preventDefault();
      }}
    >
      <button
        type="button"
        className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
        aria-expanded={open}
        onClick={() => {
          toggle(!open);
          warn(false);
          if (!open && !brief) edit(input);
        }}
      >
        <CodeXml className="size-4" /> Codex{" "}
        {tasks.length > 0 && (
          <span>
            {tasks.length} · {t(names[tasks[0]!.state])}
          </span>
        )}
        <ChevronDown className="size-3" />
      </button>
      {open && (
        <div
          className="mt-1 max-h-[42vh] space-y-2 overflow-y-auto rounded-xl border border-border bg-muted/30 p-3"
          data-testid="coding-panel"
        >
          {error && (
            <p role="alert" className="text-danger">
              {t("Не удалось выполнить действие. Проверьте доступ, Git и Codex CLI.")}
            </p>
          )}
          {busy && <p role="status">{t("Выполняется")}…</p>}
          <fieldset className="space-y-2" disabled={busy}>
            {!!board?.projects.length && (
              <>
                <select className={field + " w-full"} value={target} onChange={(e) => select(e.target.value)}>
                  <option value="">{t("Выберите проект")}</option>
                  {board.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.label} · Codex
                    </option>
                  ))}
                </select>
                <textarea
                  className={field + " w-full"}
                  rows={2}
                  maxLength={2400}
                  value={brief}
                  placeholder={t("Задача для Codex")}
                  onChange={(e) => edit(e.target.value)}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{t("Задание и итог видны в треде. История и вложения не передаются.")}</span>
                  <button type="button" className={button} disabled={!target || !brief.trim() || brief.length > 2400} onClick={create}>
                    {t("Отправить")}
                  </button>
                </div>
              </>
            )}
            {!board?.projects.length && <p>{t("Подключите Git-проект в приложении для компьютера. Нужен Codex CLI.")}</p>}
            {desktop && (
              <details open={board?.projects.length === 0}>
                <summary className="cursor-pointer text-muted-foreground">{t("Мои проекты")}</summary>
                {board?.projects
                  .filter((p) => p.owner === mine)
                  .map((p) => (
                    <div className="my-1 flex justify-between" key={p.id}>
                      {p.label}
                      <button type="button" className={button} onClick={() => run("remove", { project: p.id })}>
                        {t("Отключить")}
                      </button>
                    </div>
                  ))}
                <div className="mt-2 flex gap-2">
                  <input
                    className={field}
                    maxLength={60}
                    placeholder={t("Название проекта")}
                    value={label}
                    onChange={(e) => name(e.target.value)}
                  />
                  <button
                    type="button"
                    className={button}
                    disabled={!label.trim()}
                    onClick={() => run("register", { label }, true, () => name(""))}
                  >
                    {t("Подключить")} Codex
                  </button>
                </div>
              </details>
            )}
          </fieldset>
          {tasks.map((x) => (
            <TaskCard
              key={x.id + x.revision}
              task={x}
              mine={mine}
              run={run}
              busy={busy}
              local={desktop && !!board?.projects.some((p) => p.id === x.project && p.local)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
