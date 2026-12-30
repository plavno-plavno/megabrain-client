import type { RecurringTask } from "../../src/shared/recurring";
import type { T } from "@/lib/i18n";

export const HOUR = 3_600_000;
export const finished = (job: RecurringTask) => ["cancelled", "completed", "expired"].includes(job.status);
export const needsAttention = (job: RecurringTask) => job.stale || ["failed", "waiting_approval"].includes(job.status);
export const groups = {
  Все: () => true,
  "Требуют внимания": needsAttention,
  ["Активные"]: (job: RecurringTask) => !finished(job) && !needsAttention(job) && job.status !== "paused",
  Пауза: (job: RecurringTask) => job.status === "paused",
  ["Завершённые"]: finished,
} satisfies Record<string, (job: RecurringTask) => boolean>;

export function nextCheck(job: RecurringTask) {
  if (job.status === "waiting" && job.nextAt !== undefined && job.nextAt < Date.parse(job.expiresAt)) return job.nextAt;
}

// Cortex keeps the last 20 transitions. A pause/resume, approval or cancellation can reuse the last check number.
export function checksFor(job: RecurringTask) {
  const checks = new Map<number, RecurringTask["history"][number]>();
  for (const event of job.history) {
    if (!event.check || ["paused", "cancelled", "expired"].includes(event.status)) continue;
    const prev = checks.get(event.check);
    if (event.status === "waiting" && prev && prev.status !== "running") continue;
    checks.set(event.check, { ...event, at: prev?.at ?? event.at });
  }
  return [...checks.values()];
}

export function estimates(job: RecurringTask, from: number, to: number, now: number) {
  const first = nextCheck(job);
  const step = (job.trigger.everyMinutes ?? 0) * 60_000;
  if (job.trigger.kind !== "interval" || !first || first < now || step < 60_000 || job.stale) return [];
  const times: number[] = [];
  const offset = Math.max(1, Math.ceil((from - first) / step));
  for (let at = first + offset * step; at < Math.min(to, Date.parse(job.expiresAt)); at += step) {
    if (at >= from) times.push(at);
  }
  return times;
}

export function formatSchedule(job: RecurringTask, t: T, locale: string) {
  const tr = job.trigger;
  if (tr.kind === "cron") return [tr.expression, tr.timeZone].join(" ");
  if (tr.kind === "daily")
    return t("Ежедневно в {time}", { time: [tr.hour, tr.minute].map((n) => String(n).padStart(2, "0")).join(":") + " " + (tr.timeZone ?? "") });
  if (tr.kind === "at" && tr.at) return new Date(tr.at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  return tr.kind === "event"
    ? t("При изменении, резервный опрос каждые {n} мин", { n: tr.fallbackMinutes ?? "—" })
    : t("Каждые {n} мин", { n: tr.everyMinutes ?? "—" });
}
export function routingLabels(routing: RecurringTask["routing"], t: T) {
  return {
    ownership: routing?.ownership === "space" ? t("Пространство") : t("Личное"),
    destination: routing?.destination === "thread" ? t("Текущий тред") : t("Лично создателю"),
    notifications:
      routing?.notifications === "email" ? t("На почту профиля") : routing?.notifications === "attention_only"
        ? t("Только ошибки и согласования")
        : routing?.notifications === "in_app"
          ? t("Только в приложении")
          : t("По настройкам профиля"),
  };
}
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
  changed: "Только при изменении",
  always: "При каждом опросе",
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
  delete: "Удалить",
  notify: "Уведомление",
  transfer: "Перенос",
  analyze: "Анализ",
};

export function label(t: T, key: string) {
  return t(labels[key] ?? key);
}
export function checkColor(status: string) {
  switch (status) {
    case "waiting_approval":
      return "text-warning";
    case "failed":
      return "text-destructive";
    case "running":
      return "text-info";
    case "waiting":
    case "completed":
      return "text-success";
    default:
      return "text-muted-foreground";
  }
}
