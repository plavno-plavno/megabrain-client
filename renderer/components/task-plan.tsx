"use client";
import { z } from "zod";
import { TaskRouting } from "../../src/shared/recurring";
import { routingLabels } from "./job-monitor";
import { useT } from "@/lib/i18n";

const instant = z.iso.datetime({ offset: true });
const executor = z.strictObject({ agentId: z.string(), version: z.number().int().positive() });
const task = z.strictObject({
  title: z.string(),
  routing: TaskRouting.optional(),
  executor: executor.optional(),
  expiresAt: instant,
  finish: z.enum(["repeat", "first"]),
  context: z.enum(["none", "dialog", "thread", "space"]),
  trigger: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("at"), at: instant }),
    z.strictObject({ kind: z.literal("interval"), everyMinutes: z.number() }),
    z.strictObject({ kind: z.literal("event"), fallbackMinutes: z.number() }),
    z.strictObject({ kind: z.literal("cron"), expression: z.string(), timeZone: z.string() }),
    z.strictObject({ kind: z.literal("daily"), hour: z.number(), minute: z.number(), timeZone: z.string() }),
  ]),
  source: z.strictObject({ name: z.string(), object: z.string(), field:z.string().optional(), rowKey:z.string().optional(), keys:z.array(z.string()).optional(), contains:z.string().optional() }).optional(),
  aggregate: z.enum(["sum", "count", "min", "max"]).optional(),
  formula: z.string().optional(),
  filter: z.strictObject({ op: z.enum(["always", "changed", "present", "above", "below", "equals"]), value: z.union([z.string(), z.number(), z.boolean()]).optional() }).optional(),
  action: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("notify"), message: z.string() }),
    z.strictObject({
      kind: z.literal("analyze"),
      instruction: z.string(),
      maxCalls: z.number(),
      additionalSource: z.strictObject({ name: z.string(), object: z.string(), aggregate: z.enum(["sum", "count", "min", "max"]).optional() }).optional(),
      review: z.strictObject({ executor, instruction: z.string() }).optional(),
    }),
    z.strictObject({ kind: z.literal("transfer"), destination: z.string() }),
  ]),
});
const pad = (n: number) => String(n).padStart(2, "0");

// Render only the submitted arguments. Unknown contract versions fall back to full JSON.
export function TaskPlanPreview({ args }: { args: string }) {
  const t = useT();
  let raw: unknown;
  try {
    raw = JSON.parse(args);
  } catch {
    raw = null;
  }
  const p = task.safeParse(raw).data;
  if (!p)
    return (
      <pre dir="ltr" data-testid="approval-args" className="whitespace-pre-wrap break-all text-xs">
        {args}
      </pre>
    );
  const { trigger: g, filter: f, action: a, source } = p;
  const dynamic = g.kind === "event" || g.kind === "interval";
  const hybrid = p.formula || p.aggregate || f || (dynamic && (source || p.context !== "none"));
  const mode = a.kind !== "analyze" ? t("Код") : hybrid ? t("Код и агент") : t("Агент");
  const when =
    g.kind === "cron" ? g.expression + " " + g.timeZone : g.kind === "at"
      ? new Date(g.at).toLocaleString()
      : g.kind === "daily"
        ? t("Ежедневно в {time}", { time: pad(g.hour) + ":" + pad(g.minute) + " " + g.timeZone })
        : g.kind === "event"
          ? t("При изменении, резервный опрос каждые {n} мин", { n: g.fallbackMinutes })
          : t("Каждые {n} мин", { n: g.everyMinutes });
  const context = {
    none: t("Без переписки"),
    thread: t("Текущий тред"),
    space: t("Документы текущего пространства"),
    dialog: t("Текущий личный диалог"),
  };
  const condition = f && (f.op === "changed" ? t("Только при изменении") + " · " + t("Первая проверка без уведомления") : f.op === "always" ? t("При каждом опросе") : f.op === "present" ? t("Значение появилось") : { above: ">", below: "<", equals: "=" }[f.op] + " " + JSON.stringify(f.value));
  const action =
    a.kind === "analyze"
      ? a.instruction
      : a.kind === "notify"
        ? a.message
        : t("Перенести значение в {name}. Запись потребует отдельного подтверждения.", { name: a.destination });
  const aggregates = { sum: t("Сумма"), count: t("Количество"), min: t("Минимум"), max: t("Максимум") };
  const aggregate = p.aggregate && aggregates[p.aggregate];
  const extra = a.kind === "analyze" && a.additionalSource;
  const review = a.kind === "analyze" && a.review;
  const sources = [
    source && [source.name, source.object, source.rowKey && source.rowKey+" = "+source.keys?.join(", "), source.field, source.contains].filter(Boolean).join(" · "),
    extra && [extra.name, extra.object, extra.aggregate && aggregates[extra.aggregate]].filter(Boolean).join(" · "),
  ].filter(Boolean);
  const route = routingLabels(p.routing, t);
  const rows = [
    [t("Владелец"), route.ownership],
    [t("Куда отправлять"), route.destination],
    [t("Уведомления"), route.notifications],
    [t("Агент"), p.executor && p.executor.agentId + " · v" + p.executor.version],
    [t("Исполнение"), mode],
    [t("Источник"), sources.join("\n")],
    [t("Контекст"), context[p.context]],
    [t("Когда"), when],
    [t("Формула"), p.formula],
    [t("Расчёт"), aggregate],
    [t("Условие"), condition],
    [t("Действие"), action],
    [t("Проверка"), review ? review.executor.agentId + " · v" + review.executor.version + "\n" + review.instruction : undefined],
    [
      t("Завершение"),
      p.expiresAt === "9999-12-31T00:00:00.000Z" ? t("До отмены") : (p.finish === "first" ? t("После первого результата") : t("Повторять")) + " · " + t("до {date}", { date: new Date(p.expiresAt).toLocaleString() }),
    ],
    [t("Модель в фоне"), a.kind === "analyze" ? t("До {n} вызовов за весь срок", { n: a.maxCalls }) : t("0 вызовов")],
  ];
  return (
    <section data-testid="task-plan" className="shrink-0 space-y-3 rounded-2xl border border-brand/25 bg-brand/5 px-5 py-4">
      <h2 className="font-semibold break-words">{p.title}</h2>
      <dl className="space-y-2 text-sm">
        {rows.map(([key, value]) =>
          value ? (
            <div key={key} className="grid grid-cols-[32%_1fr] gap-3">
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-words">{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">{t("Параметры вызова")}</summary>
        <pre dir="ltr" data-testid="approval-args" className="mt-2 whitespace-pre-wrap break-all">
          {args}
        </pre>
      </details>
    </section>
  );
}
