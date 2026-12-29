import { Fragment, useState, useRef, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Clock3, History } from "lucide-react";
import { useI18n } from "@/lib/i18n";
import type { RecurringTask } from "../../src/shared/recurring";
import { Button } from "./ui/button";
import { checkColor, checksFor, estimates, HOUR, label, nextCheck } from "./job-monitor";

type WindowRange = { start: number; end: number; now: number };
const ticks = [0, 1, 2, 3, 4, 5, 6];
const position = (at: number, range: WindowRange) => (100 * (at - range.start)) / (range.end - range.start);
const visible = (at: number, range: WindowRange) => at >= range.start && at < range.end;

function Track({ job, range }: { job: RecurringTask; range: WindowRange }) {
  const { t, locale } = useI18n();
  const next = nextCheck(job);
  const past = checksFor(job).filter((e) => visible(e.at, range));
  // Group bursts in the same small region while retaining every check in the tooltip and details.
  const bins: (typeof past)[] = [];
  for (const e of past) {
    const last = bins.at(-1);
    if (last && position(e.at, range) - position(last[0]!.at, range) < 2.8) last.push(e);
    else bins.push([e]);
  }
  const future = estimates(job, range.start, range.end, range.now);
  const x = (at: number) => position(at, range) + "%";
  const clock = (at: number) => new Date(at).toLocaleTimeString(locale);
  const planned = next !== undefined && next >= range.now && visible(next, range);
  return (
    <svg className="absolute inset-0 h-full w-full overflow-visible" role="img" aria-label={job.title + " · " + t("Расписание")}>
      {ticks.map((i) => (
        <line key={i} x1={(i / 6) * 100 + "%"} x2={(i / 6) * 100 + "%"} y2="100%" className="stroke-border" />
      ))}
      {visible(range.now, range) && <line x1={x(range.now)} x2={x(range.now)} y2="100%" className="stroke-primary/60" />}
      {past.length > 1 && <line x1={x(past[0]!.at)} x2={x(past.at(-1)!.at)} y1="50%" y2="50%" className="stroke-success/40" strokeWidth="2" />}
      {planned && past.length > 0 && <line x1={x(past.at(-1)!.at)} x2={x(next)} y1="50%" y2="50%" className="stroke-muted-foreground" strokeDasharray="3 4" />}
      {future.map((at, i) =>
        i > 0 && position(at, range) - position(future[i - 1]!, range) < 1.6 ? null : (
          <circle key={at} cx={x(at)} cy="50%" r={3.5} className="stroke-muted-foreground fill-card" strokeDasharray="2 2">
            <title>
              {t("Оценка")} · {clock(at)}
            </title>
          </circle>
        ),
      )}
      {future.length > 1 && position(future[1]!, range) - position(future[0]!, range) < 1.6 && (
        <line x1={x(future[0]!)} x2={x(future.at(-1)!)} y1="50%" y2="50%" className="stroke-muted-foreground" strokeDasharray="2 4" strokeWidth="3">
          <title>
            {t("Оценка")} · {future.length}
          </title>
        </line>
      )}
      {bins.map((bin) => {
        const e = bin.at(-1)!;
        const cx = x(bin[0]!.at);
        return (
          <g key={e.check} className={checkColor(e.status)}>
            <title>{bin.map((b) => "#" + b.check + " · " + clock(b.at) + " · " + label(t, b.status)).join("\n")}</title>
            <circle cx={cx} cy="50%" r={bin.length > 1 ? 10 : 5} fill="currentColor" strokeWidth="2" className="stroke-card" />
            {bin.length > 1 && (
              <text x={cx} y="50%" textAnchor="middle" dy=".35em" className="fill-background text-[10px] font-bold">
                {bin.length}
              </text>
            )}
          </g>
        );
      })}
      {planned && (
        <circle cx={x(next)} cy="50%" r={5} className="fill-card stroke-primary" strokeWidth={2}>
          <title>
            {t("Следующая проверка")} · {clock(next)}
          </title>
        </circle>
      )}
    </svg>
  );
}

type Props = {
  jobs: RecurringTask[];
  now: number;
  selected?: string;
  select: (id: string) => void;
  identity: (job: RecurringTask) => ReactNode;
  status: (job: RecurringTask) => ReactNode;
  details: (job: RecurringTask) => ReactNode;
};
export function JobSchedule({ jobs, now, selected, select, identity, status, details }: Props) {
  const { t, locale } = useI18n();
  const [hours, setHours] = useState(6);
  const [anchor, setAnchor] = useState<number>();
  const latest = Math.max(0, ...jobs.map((j) => j.lastAt ?? 0));
  const next = jobs.filter((j) => (nextCheck(j) ?? 0) >= now).sort((a, b) => a.nextAt! - b.nextAt!);
  const timeline = useRef<HTMLDivElement>(null);
  const live = jobs.some((j) => j.status === "waiting" || j.status === "running");
  // Finished-only lists initially show the most recent activity, not a completely empty window.
  const center = anchor ?? (!live && latest ? latest : now);
  const start = Math.floor(center / HOUR) * HOUR - Math.max(1, hours / 3) * HOUR;
  const range = { start, end: start + hours * HOUR, now };
  const clock = (at: number) => new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const stamp = (at: number) => new Date(at).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const jump = (job: RecurringTask) => {
    if (selected !== job.id) select(job.id);
    timeline.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    setAnchor(job.nextAt);
  };
  return (
    <div className="space-y-4" data-testid="jobs-schedule">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" className="size-8 p-0" aria-label={t("Назад")} onClick={() => setAnchor(center - hours * HOUR)}>
            <ChevronLeft size={16} />
          </Button>
          <span className="text-xs font-medium tabular-nums">
            {stamp(start)} – {stamp(range.end)}
          </span>
          <Button variant="ghost" className="size-8 p-0" aria-label={t("Далее")} onClick={() => setAnchor(center + hours * HOUR)}>
            <ChevronRight size={16} />
          </Button>
          <Button variant="outline" className="px-3 text-xs" onClick={() => setAnchor(live ? undefined : now)}>
            <Clock3 size={14} />
            {t("Сейчас")} {clock(now)}
          </Button>
          {latest > 0 && !visible(latest, range) && (
            <Button variant="ghost" className="px-2 text-xs" onClick={() => setAnchor(latest)}>
              <History size={14} />
              {t("Последняя проверка")}
            </Button>
          )}
        </div>
        <div className="flex gap-1 rounded-full bg-muted p-1">
          {[3, 6, 12, 24].map((v) => (
            <Button key={v} variant={hours === v ? "default" : "ghost"} className="px-3 py-1 text-xs" aria-pressed={v === hours} onClick={() => setHours(v)}>
              {t("{n} ч", { n: v })}
            </Button>
          ))}
        </div>
      </div>
      <div ref={timeline} className="overflow-hidden rounded-2xl border bg-card">
        <div className="flex flex-wrap gap-x-4 gap-y-2 border-b px-4 py-3 text-xs text-muted-foreground">
          {["completed", "running", "waiting_approval", "failed"].map((s) => (
            <span key={s} className="flex items-center gap-1.5">
              <i className={"size-2 rounded-full bg-current " + checkColor(s)} />
              {label(t, s)}
            </span>
          ))}
          <span className="flex items-center gap-1.5">
            <i className="size-2 rounded-full border border-primary" />
            {t("Следующая проверка")}
          </span>
          <span className="flex items-center gap-1.5">
            <i className="size-2 rounded-full border border-dashed border-muted-foreground" />
            {t("Оценка")}
          </span>
        </div>
        <div className="overflow-x-auto" data-lenis-prevent-horizontal="">
          <div className="min-w-[780px]" dir="ltr">
            <div className="grid grid-cols-[27%_1fr_18%] items-center bg-muted px-0 text-xs text-muted-foreground">
              <span className="px-4">{t("Поручения")}</span>
              <svg className="h-10 w-full overflow-visible" aria-hidden="true">
                {ticks.map((i) => (
                  <text key={i} x={(i / 6) * 100 + "%"} y="50%" dy=".35em" textAnchor="middle" fill="currentColor">
                    {clock(start + (i * hours * HOUR) / 6)}
                  </text>
                ))}
              </svg>
              <span className="px-4 text-end">{t("Следующая проверка")}</span>
            </div>
            {jobs.map((j) => (
              <Fragment key={j.id}>
                <button
                  aria-expanded={selected === j.id}
                  data-testid="job-lane"
                  onClick={() => select(j.id)}
                  className="grid w-full grid-cols-[27%_1fr_18%] border-t text-start hover:bg-accent/60 aria-expanded:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                >
                  <div className="min-w-0 self-center py-3 ps-4 pe-7">{identity(j)}</div>
                  <div className="relative min-h-14">
                    <Track job={j} range={range} />
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1 self-center py-2 ps-6 pe-4 text-end text-xs">
                    {nextCheck(j) !== undefined && !j.stale ? (
                      <div>
                        <div className="font-medium">{stamp(j.nextAt!)}</div>
                        {j.nextAt! > now && (
                          <span className="text-muted-foreground">{t("через {countdown}", { countdown: t("{n} мин", { n: Math.ceil((j.nextAt! - now) / 60000) }) })}</span>
                        )}
                      </div>
                    ) : (
                      status(j)
                    )}
                  </div>
                </button>
                {selected === j.id && (
                  <div className="border-t bg-muted/50 p-5" dir="auto">
                    {details(j)}
                  </div>
                )}
              </Fragment>
            ))}
          </div>
        </div>
      </div>

      {next.length > 0 && (
        <div className="rounded-2xl border bg-card p-4">
          <h3 className="mb-2 text-sm font-semibold">{t("Ближайшие проверки")}</h3>
          {next.slice(0, 3).map((j) => (
            <button key={j.id} className="flex w-full items-center gap-4 rounded-lg p-2 text-start text-sm hover:bg-accent" onClick={() => jump(j)}>
              <time className="shrink-0 text-info">{stamp(j.nextAt!)}</time>
              <span className="truncate">{j.title}</span>
              <ChevronRight className="ms-auto shrink-0" size={14} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
