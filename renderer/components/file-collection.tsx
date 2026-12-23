import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Files, Search, X } from "lucide-react";
import type { SpaceFileView, ThreadSummary } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { fileName } from "@/lib/utils";
import { SpiralMark } from "@/components/ui/spring-logo";
import { Noli } from "@/components/ui/noli";

import { DateMenu, ThreadFilter, dayKey, type DateFilter } from "./file-filters";

function useToday() {
  const [today, setToday] = useState(() => new Date());
  useEffect(() => {
    const next = new Date(today);
    next.setHours(24, 0, 0, 0);
    const timer = window.setTimeout(() => setToday(new Date()), Math.max(1, next.getTime() - Date.now()));
    return () => window.clearTimeout(timer);
  }, [today]);
  return today;
}

const field =
  "flex h-10 min-w-0 items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm text-foreground transition-colors focus-within:border-ring hover:border-input";

export function FileCollection({
  files,
  threads,
  showStatus,
  canUploadHere,
  children,
  onFilter,
}: {
  files: readonly SpaceFileView[] | null;
  threads?: readonly ThreadSummary[];
  showStatus: boolean;
  canUploadHere: boolean;
  onFilter: () => void;
  children: (file: SpaceFileView, time: string, thread?: string) => ReactNode;
}) {
  const { t, locale } = useI18n();
  const [search, setSearch] = useState("");
  const [dates, setDates] = useState<DateFilter>({ period: "all" });
  const [thread, setThread] = useState("");
  const today = useToday();
  const isFiltered = Boolean(search.trim() || dates.period !== "all" || thread);
  const reset = () => {
    setSearch("");
    setThread("");
    setDates({ period: "all" });
    onFilter();
  };
  const titles = useMemo(() => new Map(threads?.map((item) => [item.id, item.title])), [threads]);
  const options = useMemo(() => {
    const counts = new Map<string, number>();
    for (const f of files ?? []) {
      const id = f.originThreadId ?? "*";
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    if (thread && !counts.has(thread)) counts.set(thread, 0);
    const available = Array.from(counts, ([id, count]) => ({ id, title: titles.get(id) ?? id, count }))
      .filter((item) => item.id !== "*")
      .sort((a, b) => a.title.localeCompare(b.title, locale, { numeric: true }));
    return [{ id: "", title: t("Все треды"), count: files?.length ?? 0 }, { id: "*", title: t("Без треда"), count: counts.get("*") ?? 0 }, ...available];
  }, [files, titles, thread, locale, t]);
  const sorted = useMemo(
    () =>
      files
        ?.map((file) => {
          const date = new Date(file.createdAt);
          return { file, date, day: dayKey(date), stamp: Number.isFinite(+date) ? +date : -Infinity };
        })
        .sort((a, b) => b.stamp - a.stamp || a.file.path.localeCompare(b.file.path, locale, { numeric: true })) ?? [],
    [files, locale],
  );
  const { groups, count } = useMemo(() => {
    const first = new Date(today);
    if (dates.period === "week") first.setDate(first.getDate() - 6);
    if (dates.period === "month") first.setDate(first.getDate() - 29);
    const min = dates.period === "custom" ? dates.from : dayKey(first);
    const max = dates.period === "custom" ? dates.to : dayKey(today);
    const query = search.trim().toLocaleLowerCase(locale);
    const groups = new Map<string, typeof sorted>();
    let count = 0;
    for (const item of sorted) {
      const { file, day } = item;
      if (thread && (thread === "*" ? Boolean(file.originThreadId) : file.originThreadId !== thread)) continue;
      if (dates.period !== "all" && (!day || (min && day < min) || (max && day > max))) continue;
      if (query && !fileName(file.path).toLocaleLowerCase(locale).includes(query)) continue;
      const group = groups.get(day);
      if (group) group.push(item);
      else groups.set(day, [item]);
      count++;
    }
    return { groups, count };
  }, [sorted, dates, search, today, locale, thread]);
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric" }), [locale]);
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }), [locale]);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className={field + " grow basis-52"}>
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              type="search"
              data-testid="file-search"
              aria-label={t("Поиск по названию")}
              placeholder={t("Поиск по названию")}
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                onFilter();
              }}
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
            />
          </label>
          <div className="relative flex min-w-0 grow basis-full gap-2 @2xl:grow-0 @2xl:basis-auto">
            <DateMenu
              today={today}
              value={dates}
              onSelect={(v) => {
                setDates(v);
                onFilter();
              }}
            />
            {threads && (
              <ThreadFilter
                options={options}
                selected={thread}
                onSelect={(id) => {
                  setThread(id);
                  onFilter();
                }}
              />
            )}
          </div>
        </div>
        {isFiltered && (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span role="status">{files && t("Показано {count} из {total}", { count, total: files.length })}</span>
            <button type="button" className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 font-medium text-brand hover:bg-accent" data-testid="file-reset" onClick={reset}>
              <X className="size-3.5" />
              {t("Сбросить фильтры")}
            </button>
          </div>
        )}
      </div>
      {!files && showStatus && <SpiralMark spin className="mx-auto size-5" />}
      {showStatus && files && !count && (
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border py-12 text-center text-sm text-muted-foreground" data-testid="space-empty">
          {isFiltered ? <Files className="size-7" /> : <Noli pose="nap" />}
          <p className="px-4">
            {isFiltered ? t("Файлы не найдены") : canUploadHere ? t("Здесь пока пусто. Добавьте файл, я подвинусь.") : t("Здесь пока пусто.")}
          </p>
        </div>
      )}
      {Array.from(groups, ([day, rows]) => (
        <section key={day} data-testid="file-day" className="space-y-2.5">
          <h3 className="flex items-center gap-2 text-sm font-semibold">
            {day === dayKey(today) ? t("Сегодня") : day === dayKey(yesterday) ? t("Вчера") : day ? dateFormat.format(rows[0]!.date) : t("Без даты")}
            <span className="rounded-full bg-secondary px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">{rows.length}</span>
          </h3>
          <ul className="space-y-2.5">
            {rows.map(({ file, date }) =>
              children(file, day ? timeFormat.format(date) : "", file.originThreadId ? (titles.get(file.originThreadId) ?? file.originThreadId) : undefined),
            )}
          </ul>
        </section>
      ))}
    </div>
  );
}
