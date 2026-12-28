"use client";
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Page } from "./page";
import { Button } from "./ui/button";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import type { RecurringTask, TaskCommand } from "../../src/shared/recurring";

const labels: Record<string, string> = {
  waiting: "Ожидание",
  running: "Выполняется",
  waiting_approval: "Требуется решение",
  paused: "Пауза",
  cancelled: "Отменено",
  expired: "Истёк срок",
  completed: "Готово",
  failed: "Сбой",
  sum: "Сумма",
  count: "Количество",
  min: "Минимум",
  max: "Максимум",
  present: "Значение есть",
  above: "Выше порога",
  below: "Ниже порога",
  equals: "Совпадение",
  code: "Код",
  agent: "Агент",
  hybrid: "Код и агент",
  dialog: "Диалог",
  thread: "Тред",
  space: "Пространство",
  none: "Без переписки",
  access: "Проверьте доступ к источнику",
  source: "Источник недоступен или формат изменился",
  conflict: "В назначении уже другое значение",
  verify: "Проверьте результат записи",
  budget: "Исчерпан бюджет",
  model: "Ошибка модели или учёта токенов",
  delivery: "Не удалось доставить результат",
  runtime: "Исполнитель не ответил",
  schedule: "Ошибка расписания",
  pause: "Приостановить",
  resume: "Продолжить",
  restart: "Перезапустить",
  approve: "Подтвердить запись",
  cancel: "Отменить поручение",
  notify: "Уведомление",
  transfer: "Перенос",
  analyze: "Анализ",
};
const date = (at: number | string) => new Date(at).toLocaleString();
const done = (r: RecurringTask) => ["cancelled", "completed", "expired"].includes(r.status);
const needs = (r: RecurringTask) => r.stale || ["failed", "waiting_approval"].includes(r.status);

export function RecurringTasks() {
  const t = useT();
  const label = (v: string) => t(labels[v] ?? v);
  const [rows, setRows] = useState<RecurringTask[]>();
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("Все");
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
        setRows(result.value);
        setError("");
      } catch {
        if (live) setError("Не удалось обновить поручения");
      } finally {
        if (live) timer = setTimeout(() => void load(), 15000);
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
      await new Promise((resolve) => setTimeout(resolve, 750));
      setRefresh((i) => i + 1);
    } catch {
      setError("Команда не выполнена. Обновите статус и повторите.");
    } finally {
      setBusy("");
    }
  }
  const filters: Record<string, (r: RecurringTask) => boolean> = {
    Все: () => true,
    Активные: (r) => !done(r) && !needs(r),
    "Требуют внимания": needs,
    Завершённые: done,
  };
  const visible = rows?.filter(filters[filter]!);
  return (
    <Page
      wide
      testId="recurring"
      title={t("Поручения")}
      lead={t("Создавайте поручения в чате. Они работают и при закрытом приложении.")}
      actions={
        <Button variant="outline" onClick={() => setRefresh((i) => i + 1)}>
          <RefreshCw size={14} />
          {t("Обновить")}
        </Button>
      }
    >
      <div className="flex flex-wrap gap-2">
        {Object.entries(filters).map(([k, test]) => (
          <Button key={k} aria-pressed={filter === k} variant={filter === k ? "default" : "ghost"} onClick={() => setFilter(k)}>
            {t(k)} {rows?.filter(test).length}
          </Button>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {t(error)}
        </p>
      )}
      {!rows && !error && <p>{t("Загрузка…")}</p>}
      {!visible?.length && rows && (
        <p className="rounded-xl border border-dashed p-6 text-muted-foreground">
          {t(rows.length || page ? "Здесь пока нет поручений" : "Попробуйте написать в чате «Напомни мне завтра в 10:00 проверить договор».")}
        </p>
      )}
      {visible?.map((r) => {
        const tr = r.trigger;
        const schedule =
          tr.kind === "daily"
            ? t("Ежедневно") + " " + String(tr.hour).padStart(2, "0") + ":" + String(tr.minute).padStart(2, "0") + " " + tr.timeZone
            : tr.kind === "at"
              ? date(tr.at!)
              : (tr.kind === "event" ? t("Событие и опрос каждые") : t("Каждые")) +
                " " +
                (tr.everyMinutes ?? tr.fallbackMinutes) +
                " " +
                t("мин");
        const command = (action: TaskCommand["command"]) => (
          <Button
            disabled={!!busy}
            variant={action === "approve" ? "default" : "outline"}
            onClick={() => {
              const input = { id: r.id, revision: r.revision, command: action };
              if (action === "cancel" || action === "approve") setConfirm(input);
              else void control(input);
            }}
          >
            {label(action)}
          </Button>
        );
        return (
          <article key={r.id} className="space-y-3 rounded-2xl border bg-card p-5 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="break-words text-base font-semibold">{r.title}</h2>
              <strong className={needs(r) ? "text-amber-600" : "text-muted-foreground"}>
                {r.stale ? t("Проверка задерживается") : label(r.status)}
              </strong>
            </div>
            <p>
              {schedule} · {r.aggregate && label(r.aggregate) + " → "}
              {r.predicate && label(r.predicate) + " → "}
              {label(r.action)} · {label(r.mode)} · {r.agentId}
            </p>
            <p className="break-all text-muted-foreground">
              {t("Контекст")} · {label(r.context)} {r.contextId} {r.context === "thread" && r.spaceId}{" "}
              {r.source && " · " + r.source.name + " / " + r.source.object}
            </p>
            <p className="text-muted-foreground">
              {t("Проверок")} {r.checks} · {t("Пропущено")} {r.skipped} · {t("Результатов")} {r.matches} · {t("Вызовы модели")} {r.calls}/
              {r.maxCalls} · {t("Токены")} {r.tokens}
            </p>
            {r.status === "waiting" && r.nextAt && (
              <p>
                {t("Следующая проверка")} · {date(r.nextAt)}
              </p>
            )}
            {r.fault && r.status === "failed" && <p className="text-destructive">{label(r.fault)}</p>}
            {r.approval && (
              <p className="rounded-lg bg-accent p-3">
                {t("Записать")} <b>{r.approval.value}</b> → {r.approval.destination} / {r.source?.object}
              </p>
            )}
            <details>
              <summary className="cursor-pointer">
                {t("История и срок")} · {date(r.expiresAt)}
              </summary>
              <p className="my-2 break-all text-muted-foreground">{r.id}</p>
              {r.history
                .slice()
                .reverse()
                .map((h, i) => (
                  <p className="py-1 text-xs tabular-nums" key={i}>
                    {date(h.at)} · #{h.check} · {label(h.status)} {h.fault && label(h.fault)} · {h.tokens} {t("токенов")}
                  </p>
                ))}
            </details>
            {!done(r) && (
              <div className="flex flex-wrap gap-2">
                {confirm?.id === r.id && confirm.revision === r.revision ? (
                  <>
                    <Button onClick={() => void control(confirm)}>
                      {t("Да")}, {label(confirm.command)}
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirm(undefined)}>
                      {t("Назад")}
                    </Button>
                  </>
                ) : (
                  <>
                    {r.status === "waiting" && command("pause")}
                    {r.status === "paused" && command("resume")}
                    {r.status === "failed" && command("restart")}
                    {r.approval && command("approve")}
                    {command("cancel")}
                  </>
                )}
              </div>
            )}
          </article>
        );
      })}
      <div className="flex gap-3">
        {page > 0 && <Button onClick={() => setPage(page - 1)}>{t("Назад")}</Button>}
        {rows?.length === 100 && <Button onClick={() => setPage(page + 1)}>{t("Далее")}</Button>}
      </div>
    </Page>
  );
}
