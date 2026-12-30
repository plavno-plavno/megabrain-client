"use client";
import { Fragment, useEffect, useState } from "react";
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ArrowRightLeft,
  Bell,
  CalendarClock,
  Warehouse,
  Truck,
  Trash2,
  ReceiptText,
  Calculator,
  Handshake,
  CalendarRange,
  ChartNoAxesCombined,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CirclePause,
  CircleX,
  Clock3,
  ClockAlert,
  ListChecks,
  Loader,
  RefreshCw,
  Rows3,
  Search,
  Sparkles,
} from "lucide-react";
import { Page } from "./page";
import { Button } from "./ui/button";
import { api } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { useAppearanceFlag } from "@/lib/appearance";
import { cn } from "@/lib/utils";
import type { RecurringTask, TaskCommand } from "../../src/shared/recurring";
import { routingLabels, checkColor, checksFor, finished, formatSchedule, groups, label, needsAttention, nextCheck } from "./job-monitor";
import { JobSchedule } from "./job-schedule";

function TaskSteps({ steps }: { steps: NonNullable<RecurringTask["steps"]> }) {
  const { t, locale } = useI18n();
  const time = new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond" });
  return (
    <ol data-testid="job-steps" className="w-full space-y-1.5 rounded-xl bg-secondary/50 p-3 text-xs tabular-nums">
      {steps.map((step, index) => (
        <li key={index} className="flex flex-wrap items-center gap-2">
          <span className="grid size-5 place-items-center rounded-full border text-muted-foreground">{index + 1}</span>
          <span>
            {step.kind === "read" ? t("Источник") : t("Агент")} · <b>{step.name}</b>
            {step.version && " · v" + step.version}
          </span>
          <span className="ms-auto text-muted-foreground">
            {step.durationMs !== undefined && time.format(step.durationMs)}
            {step.tokens ? " · " + step.tokens + " " + t("токенов") : ""}
          </span>
          <span className={checkColor(step.status)}>{step.status === "skipped" ? t("Пропущено") : label(t, step.status)}</span>
        </li>
      ))}
    </ol>
  );
}
function IntervalEditor({ job, disabled, save }: { job: RecurringTask; disabled: boolean; save: (input: TaskCommand) => void }) {
  const { t } = useI18n();
  const [minutes, setMinutes] = useState(String(job.trigger.everyMinutes));
  const value = Number(minutes);
  const valid =
    Number.isInteger(value) && value >= 5 && value <= 43200 && value !== job.trigger.everyMinutes && Date.now() + value * 60000 < Date.parse(job.expiresAt);
  return (
    <form
      className="flex flex-wrap items-center gap-2 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !disabled) save({ id: job.id, revision: job.revision, command: "reschedule", everyMinutes: value });
      }}
    >
      <label className="flex items-center gap-2">
        {t("Интервал, мин")}
        <input
          type="number"
          min={5}
          max={43200}
          step={1}
          required
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
          className="w-24 rounded-lg border bg-background px-2 py-1.5 tabular-nums"
        />
      </label>
      <Button type="submit" variant="outline" disabled={!valid || disabled}>
        {t("Сохранить")}
      </Button>
    </form>
  );
}
const sourceIcons: Record<string, typeof Bell> = {
  inventory: Warehouse,
  warehouse: Warehouse,
  shipments: Truck,
  overdue: CalendarClock,
  metrics: Calculator,
  debt: ReceiptText,
  deals: Handshake,
};
const statusIcons: Record<string, typeof Bell> = {
  stale: ClockAlert,
  waiting: Clock3,
  waiting_approval: ClockAlert,
  failed: CircleAlert,
  running: Loader,
  paused: CirclePause,
  completed: CircleCheck,
};
type Sort = "title" | "lastAt" | "nextAt" | "matches";
function Status({ job }: { job: RecurringTask }) {
  const { t } = useI18n();
  const status = job.stale ? "stale" : job.status;
  const Icon = statusIcons[status] ?? CircleX;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium",
        job.stale || status === "waiting_approval"
          ? "bg-warning/10 text-warning"
          : status === "failed"
            ? "bg-destructive/10 text-destructive"
            : status === "running"
              ? "bg-info/10 text-info"
              : status === "completed" || status === "waiting"
                ? "bg-success/10 text-success"
                : "bg-secondary text-muted-foreground",
      )}
    >
      <Icon size={14} className="shrink-0" />
      {job.stale ? t("Проверка задерживается") : label(t, status)}
    </span>
  );
}
function Identity({ job, frequency = false }: { job: RecurringTask; frequency?: boolean }) {
  const { t, locale } = useI18n();
  const Icon = job.action === "transfer" ? ArrowRightLeft : job.action === "analyze" ? ChartNoAxesCombined : (sourceIcons[job.source?.name ?? ""] ?? Bell);
  const source = job.source ? job.source.name + " / " + job.source.object : label(t, job.context);
  const subtitle = frequency ? formatSchedule(job, t, locale) : label(t, job.action) + " · " + source;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl border bg-secondary">
        <Icon size={17} />
      </span>
      <div className="min-w-0">
        <div className="line-clamp-2 text-sm font-medium wrap-anywhere" title={job.title}>
          {job.title}
        </div>
        <div className="mt-0.5 truncate text-xs text-muted-foreground" title={subtitle}>
          {job.routing?.ownership === "space" && t("Пространство") + " · "}
          {subtitle}
        </div>
      </div>
    </div>
  );
}
function Recent({ job }: { job: RecurringTask }) {
  const { t, locale } = useI18n();
  const entries = checksFor(job).slice(-12);
  return (
    <div className="flex gap-0.5" aria-label={t("Последние проверки")}>
      {entries.map((e) => (
        <span
          key={e.check}
          className={cn("h-4 w-1.5 rounded-xs bg-current", checkColor(e.status))}
          title={"#" + e.check + " · " + new Date(e.at).toLocaleString(locale) + " · " + label(t, e.status)}
        />
      ))}
      {Array.from({ length: 12 - entries.length }, (_, i) => (
        <span key={"empty" + i} className="h-4 w-1.5 rounded-xs bg-border" />
      ))}
    </div>
  );
}

export function RecurringTasks() {
  const { t, locale } = useI18n();
  const [schedule, setSchedule] = useAppearanceFlag("megabrain.jobsSchedule");
  const [now, setNow] = useState(() => Date.now());
  const [rows, setRows] = useState<RecurringTask[]>();
  const [filter, setFilter] = useState<keyof typeof groups>("Все");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const [sort, setSort] = useState<{ key: Sort; dir: number }>();
  const [page, setPage] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [confirm, setConfirm] = useState<TaskCommand>();
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const result = await api()?.listRecurring(page);
        if (!live) return;
        if (!result?.ok) throw new Error();
        if (page > 0 && result.value.length === 0) {
          setPage(page - 1);
          return;
        }
        setRows(result.value);
        setError("");
      } catch {
        if (live) setError("Не удалось обновить поручения");
      } finally {
        if (live) {
          setNow(Date.now());
          timer = setTimeout(() => void load(), 15000);
        }
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [page, refresh]);
  async function control(input: TaskCommand) {
    setBusy(input.id);
    setConfirm(undefined);
    try {
      const result = await api()?.controlRecurring(input);
      if (!result?.ok) throw new Error();
      if (input.command === "delete") {
        setRows((items) => items?.filter((r) => r.id !== input.id));
        setSelected((id) => id === input.id ? undefined : id);
        setError("");
      } else {
        await new Promise((resolve) => setTimeout(resolve, 750));
      }
      setRefresh((n) => n + 1);
    } catch {
      setError("Команда не выполнена. Обновите статус и повторите.");
    } finally {
      setBusy("");
    }
  }
  const resetSelection = () => {
    setSelected(undefined);
    setConfirm(undefined);
  };
  const select = (id: string) => {
    setSelected(selected === id ? undefined : id);
    setConfirm(undefined);
  };
  const changePage = (n: number) => {
    resetSelection();
    setRows(undefined);
    setPage(n);
  };
  const all = rows ?? [];
  const search = query.trim().toLocaleLowerCase(locale);
  const found = all.filter(
    (r) => !search || [r.title, r.agentId, r.source?.name, r.source?.object, label(t, r.action)].some((s) => s?.toLocaleLowerCase(locale).includes(search)),
  );
  const visible = found.filter(groups[filter]);
  visible.sort((a, b) => {
    if (!sort) {
      const rank = (r: RecurringTask) => (needsAttention(r) ? 0 : finished(r) ? 4 : r.status === "paused" ? 3 : r.status === "running" ? 1 : 2);
      return rank(a) - rank(b) || (nextCheck(a) ?? Infinity) - (nextCheck(b) ?? Infinity) || 0;
    }
    const { key, dir } = sort;
    if (key === "title") return dir * a.title.localeCompare(b.title, locale);
    const x = key === "nextAt" ? nextCheck(a) : a[key],
      y = key === "nextAt" ? nextCheck(b) : b[key];
    if (x === undefined || y === undefined) return Number(x === undefined) - Number(y === undefined);
    return dir * (x - y);
  });
  const fmt = (n: number) => n.toLocaleString(locale);
  const date = (at: number | string) => new Date(at).toLocaleString(locale);
  const time = (at: number | undefined, upcoming = false) => {
    if (at === undefined) return "—";
    const d = new Date(at);
    return (
      <time dateTime={d.toISOString()} title={date(at)} className="tabular-nums">
        {upcoming && at > now && at - now < 3600000 ? (
          <span className="inline text-info">{t("через {countdown}", { countdown: t("{n} мин", { n: Math.ceil((at - now) / 60000) }) })}</span>
        ) : (
          <>
            {d.toDateString() !== new Date(now).toDateString() && (
              <span className="block text-xs text-muted-foreground">{d.toLocaleDateString(locale, { day: "numeric", month: "short" })}</span>
            )}
            {d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}
          </>
        )}
      </time>
    );
  };
  const sum = (key: "checks" | "matches" | "tokens") => all.reduce((n, r) => n + r[key], 0);
  const stats = [
    { key: "Требуют внимания", n: all.filter(needsAttention).length, Icon: CircleAlert, color: "text-warning" },
    { key: "Проверок", n: sum("checks"), Icon: Activity, color: "text-info" },
    { key: "Результатов", n: sum("matches"), Icon: ListChecks, color: "text-success" },
    { key: "Токены", n: sum("tokens"), Icon: Sparkles, color: "text-foreground" },
  ];
  function buttons(r: RecurringTask, quick = false) {
    if (r.access === "view" || (finished(r) && (quick || r.access))) return null;
    const command = (action: TaskCommand["command"]) => {
      const input = { id: r.id, revision: r.revision, command: action };
      return (
        <Button
          className="px-3 text-xs"
          variant={action === "approve" ? "default" : action === "cancel" || action === "delete" ? "ghost" : "outline"}
          disabled={!!busy}
          onClick={() => {
            if (action === "cancel" || action === "approve" || action === "delete") {
              setSelected(r.id);
              setConfirm(input);
            } else void control(input);
          }}
        >
          {action === "delete" && <Trash2 size={14} aria-hidden />}
          {label(t, action)}
        </Button>
      );
    };
    const confirming = confirm?.id === r.id && confirm.revision === r.revision;
    if (quick && confirming) return null;
    return (
      <div className="flex flex-wrap items-center gap-2">
        {confirming ? (
          <>
            {confirm.command === "delete" && (
              <p className="w-full text-sm" role="alert">
                {t("Удалить поручение «{title}» и историю проверок?", { title: r.title })}{" "}
                {!finished(r) && t("Новые проверки прекратятся.")}{" "}
                {r.routing?.ownership === "space" && t("Поручение исчезнет у всех участников пространства.")}
              </p>
            )}
            <Button disabled={!!busy} variant={confirm.command === "cancel" || confirm.command === "delete" ? "destructive" : "default"} onClick={() => void control(confirm)}>
              {t("Да")}, {label(t, confirm.command)}
            </Button>
            <Button variant="outline" onClick={() => setConfirm(undefined)}>
              {t("Назад")}
            </Button>
          </>
        ) : (
          <>
            {!quick && r.status === "waiting" && command("pause")}
            {!r.access && !quick && r.status === "paused" && command("resume")}
            {!r.access && r.status === "failed" && command("restart")}
            {!finished(r) && !r.access && r.approval && command("approve")}
            {!quick && !finished(r) && command("cancel")}
            {!quick && !r.access && command("delete")}
          </>
        )}
      </div>
    );
  }
  function problem(r: RecurringTask) {
    return (
      <>
        {r.status === "failed" && r.fault && <div className="text-xs text-destructive">{label(t, r.fault)}</div>}
        {r.approval && (
          <div className="text-xs text-warning wrap-anywhere">
            {t("Записать")} <b>{r.approval.value}</b> → {r.approval.destination} / {r.source?.object}
          </div>
        )}
      </>
    );
  }
  function details(r: RecurringTask) {
    const route = routingLabels(r.routing, t);
    return (
      <div className="space-y-4 text-start text-sm wrap-anywhere" data-testid="job-details">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Identity job={r} />
          <Status job={r} />
        </div>
        {problem(r)}
        {buttons(r)}
        {r.steps?.length && r.status !== "running" ? <TaskSteps steps={r.steps} /> : null}
        {!r.access && r.trigger.kind === "interval" && ["paused", "waiting"].includes(r.status) && (
          <IntervalEditor key={r.id + "/" + r.revision} job={r} disabled={!!busy || confirm?.id === r.id} save={control} />
        )}
        <div className="grid gap-4 border-y py-4 text-xs @xl:grid-cols-2">
          <div className="space-y-1.5">
            <p>{formatSchedule(r, t, locale)}</p>
            <p>
              {t("Владелец")} · {route.ownership} {r.routing?.ownership === "space" && r.spaceId}
            </p>
            <p>
              {t("Куда отправлять")} · {route.destination} {r.routing?.destination === "thread" && r.threadId}
            </p>
            <p>
              {t("Уведомления")} · {route.notifications}
            </p>
            <p>
              {[r.aggregate, r.predicate, r.action, r.mode]
                .filter(Boolean)
                .map((v) => label(t, v!))
                .join(" → ")}{" "}
              · {r.agentId}
              {r.executorVersion && " · v" + r.executorVersion}
            </p>
            <p className="text-muted-foreground">
              {t("Контекст")} · {label(t, r.context)} {r.contextId} {r.context === "thread" && r.spaceId}
            </p>
          </div>
          <div className="space-y-1.5">
            <p>
              {t("Проверок")} <b>{fmt(r.checks)}</b> · {t("Пропущено")} <b>{fmt(r.skipped)}</b> · {t("Результатов")} <b>{fmt(r.matches)}</b>
            </p>
            <p>
              {t("Вызовы модели")}{" "}
              <b>
                {r.calls}/{r.maxCalls}
              </b>{" "}
              · {t("Токены")} <b>{fmt(r.tokens)}</b>
            </p>
            {nextCheck(r) !== undefined && (
              <p>
                {t("Следующая проверка")} · {date(r.nextAt!)}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap justify-between gap-2 text-xs">
          <b>
            {t("История и срок")} · {r.expiresAt === "9999-12-31T00:00:00.000Z" ? t("До отмены") : date(r.expiresAt)}
          </b>
          <span className="select-text text-muted-foreground">{r.id}</span>
        </div>
        <div className="divide-y text-xs tabular-nums">
          {r.history
            .slice()
            .reverse()
            .map((h, i) => (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2" key={i}>
                <span className="text-muted-foreground">{date(h.at)}</span>
                <span>#{h.check}</span>
                {h.everyMinutes && <span>{t("Каждые {n} мин", { n: h.everyMinutes })}</span>}
                <span className={checkColor(h.status)}>
                  {label(t, h.status)} {h.fault && label(t, h.fault)}
                </span>
                <span className="ms-auto text-muted-foreground">
                  {fmt(h.tokens)} {t("токенов")}
                </span>
                {h.steps?.length && h.status !== "running" ? (
                  <details className="w-full">
                    <summary className="cursor-pointer text-muted-foreground">{h.steps.map((s) => s.name).join(" → ")}</summary>
                    <TaskSteps steps={h.steps} />
                  </details>
                ) : null}
              </div>
            ))}
        </div>
      </div>
    );
  }

  const heading = (key: Sort, title: string) => {
    const Icon = sort?.key !== key ? ArrowUpDown : sort.dir === 1 ? ArrowUp : ArrowDown;
    return (
      <th
        className={cn("font-medium", key === "title" ? "w-[29%]" : key === "matches" ? "w-[12%]" : "")}
        aria-sort={sort?.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}
      >
        <button
          className="flex items-center gap-1 text-start hover:text-foreground"
          onClick={() => setSort(sort?.key !== key ? { key, dir: 1 } : sort.dir === 1 ? { key, dir: -1 } : undefined)}
        >
          {t(title)}
          <Icon size={12} className="shrink-0" />
        </button>
      </th>
    );
  };
  return (
    <Page
      wide="full"
      testId="recurring"
      title={t("Поручения")}
      lead={t("Создавайте поручения в чате. Они работают и при закрытом приложении.")}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-full border bg-card p-1">
            <Button
              variant={!schedule ? "default" : "ghost"}
              aria-pressed={!schedule}
              onClick={() => {
                setSchedule(false);
                resetSelection();
              }}
            >
              <Rows3 size={15} />
              {t("Обзор")}
            </Button>
            <Button
              variant={schedule ? "default" : "ghost"}
              aria-pressed={schedule}
              onClick={() => {
                setSchedule(true);
                resetSelection();
              }}
            >
              <CalendarRange size={15} />
              {t("Расписание")}
            </Button>
          </div>
          <Button variant="outline" className="size-9 p-0" aria-label={t("Обновить")} title={t("Обновить")} onClick={() => setRefresh((n) => n + 1)}>
            <RefreshCw size={15} />
          </Button>
        </div>
      }
    >
      {error && (
        <p role="alert" className="text-destructive">
          {t(error)}
        </p>
      )}
      {!rows && !error && <p>{t("Загрузка…")}</p>}
      {rows && (
        <div className="@container space-y-4">
          {(page > 0 || all.length === 100) && (
            <p className="text-xs text-muted-foreground">
              {t("Только текущая страница")} · {page + 1}
            </p>
          )}
          {!schedule && all.length > 0 && (
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border bg-border @2xl:grid-cols-4">
              {stats.map(({ key, n, Icon, color }) => (
                <div key={key} className="flex items-center justify-between gap-2 bg-card px-4 py-4 @4xl:px-6">
                  <div>
                    <p className="text-xs text-muted-foreground">{t(key)}</p>
                    <p className="mt-1 text-xl font-semibold tabular-nums @4xl:text-2xl">{fmt(n)}</p>
                  </div>
                  <Icon size={20} className={cn("hidden shrink-0 @3xl:block", color)} />
                </div>
              ))}
            </div>
          )}
          {all.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-1">
                {(Object.keys(groups) as (keyof typeof groups)[]).map((k) => (
                  <Button
                    key={k}
                    variant={filter === k ? "default" : "ghost"}
                    className="px-3 text-xs"
                    aria-pressed={filter === k}
                    onClick={() => {
                      setFilter(k);
                      resetSelection();
                    }}
                  >
                    {t(k)}
                    <span className="tabular-nums opacity-75">{found.filter(groups[k]).length}</span>
                  </Button>
                ))}
              </div>
              <label className="flex w-full items-center gap-2 rounded-full border border-input px-3 py-2 text-muted-foreground focus-within:ring-1 focus-within:ring-ring @sm:w-48">
                <Search size={15} />
                <input
                  className="w-full min-w-0 bg-transparent text-sm text-foreground outline-none"
                  type="search"
                  value={query}
                  aria-label={t("Поиск")}
                  placeholder={t("Поиск")}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    resetSelection();
                  }}
                />
              </label>
            </div>
          )}
          {!visible.length ? (
            <p className="rounded-2xl border border-dashed p-6 text-sm text-muted-foreground">
              {t(all.length || page ? "Здесь пока нет поручений" : "Попробуйте написать в чате «Напомни мне завтра в 10:00 проверить договор».")}
            </p>
          ) : schedule ? (
            <JobSchedule
              jobs={visible}
              now={now}
              selected={selected}
              select={select}
              identity={(j) => <Identity job={j} frequency />}
              status={(j) => <Status job={j} />}
              details={details}
            />
          ) : (
            <div className="overflow-hidden rounded-2xl border bg-card" data-testid="jobs-overview">
              <table className="block w-full table-fixed text-start text-sm @3xl:table">
                <thead className="hidden border-b bg-muted text-start text-xs text-muted-foreground @3xl:table-header-group">
                  <tr className="text-start [&>th]:p-3 [&>th]:text-start [&>th]:font-medium">
                    {heading("title", "Поручения")}
                    <th className="w-[17%]">{t("Статус")}</th>
                    {heading("lastAt", "Последняя проверка")}
                    {heading("nextAt", "Следующая проверка")}
                    {heading("matches", "Результатов")}
                    <th className="hidden w-[122px] @5xl:table-cell">{t("Последние проверки")}</th>
                    <th className="w-24" aria-label={t("Просмотр")} />
                  </tr>
                </thead>
                <tbody className="block divide-y @3xl:table-row-group">
                  {visible.map((r) => {
                    const expanded = selected === r.id;
                    const name = (
                      <button className="block w-full text-start hover:underline" aria-expanded={expanded} onClick={() => select(r.id)}>
                        <Identity job={r} />
                      </button>
                    );
                    const flag = (
                      <div className="space-y-1.5">
                        <Status job={r} />
                        {!expanded && problem(r)}
                        {!expanded && (r.approval || r.status === "failed") && buttons(r, true)}
                      </div>
                    );
                    const toggle = (
                      <Button
                        variant="ghost"
                        className="size-8 p-0"
                        aria-label={t("Просмотр") + " · " + r.title}
                        aria-expanded={expanded}
                        onClick={() => select(r.id)}
                      >
                        <ChevronDown size={16} className={expanded ? "rotate-180" : ""} />
                      </Button>
                    );
                    return (
                      <Fragment key={r.id}>
                        <tr className="grid grid-cols-[1fr_1fr_auto] items-center gap-3 p-4 hover:bg-accent/40 @3xl:table-row @3xl:[&>td]:p-3">
                          <td className="col-span-2 min-w-0">{name}</td>
                          <td className="col-span-2">{flag}</td>
                          <td className="text-xs @3xl:text-sm">
                            <span className="block text-muted-foreground @3xl:hidden">{t("Последняя проверка")}</span>
                            {time(r.lastAt)}
                          </td>
                          <td className="text-xs @3xl:text-sm">
                            <span className="block text-muted-foreground @3xl:hidden">{t("Следующая проверка")}</span>
                            {time(nextCheck(r), true)}
                            <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">{formatSchedule(r, t, locale)}</p>
                          </td>
                          <td className="tabular-nums">
                            <span className="block text-xs text-muted-foreground @3xl:hidden">{t("Результатов")}</span>
                            <b className="font-semibold">{fmt(r.matches)}</b>
                            <p className="mt-1 text-xs text-muted-foreground">
                              {t("Проверок")} {fmt(r.checks)}
                            </p>
                          </td>
                          <td className="col-start-3 row-start-2 @3xl:hidden @5xl:table-cell">
                            <Recent job={r} />
                          </td>
                          <td className="col-start-3 row-start-1 justify-self-end">
                            <div className="flex justify-end">
                              {!expanded && !r.access && (
                                <Button
                                  variant="ghost"
                                  className="size-8 p-0 text-muted-foreground hover:text-destructive"
                                  aria-label={t("Удалить") + " · " + r.title}
                                  title={t("Удалить")}
                                  disabled={!!busy}
                                  onClick={() => {
                                    setSelected(r.id);
                                    setConfirm({ id: r.id, revision: r.revision, command: "delete" });
                                  }}
                                >
                                  <Trash2 size={15} aria-hidden />
                                </Button>
                              )}
                              {toggle}
                            </div>
                          </td>
                        </tr>
                        {expanded && (
                          <tr className="block @3xl:table-row">
                            <td colSpan={7} className="block bg-muted/50 p-5 @3xl:table-cell">
                              {details(r)}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex gap-3">
            {page > 0 && <Button onClick={() => changePage(page - 1)}>{t("Назад")}</Button>}
            {all.length === 100 && <Button onClick={() => changePage(page + 1)}>{t("Далее")}</Button>}
          </div>
        </div>
      )}
    </Page>
  );
}
