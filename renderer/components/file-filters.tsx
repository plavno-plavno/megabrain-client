"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Hash, Layers, Search, Unlink } from "lucide-react";
import { useI18n, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type DateFilter = { period: "all" | "today" | "week" | "month" } | { period: "custom"; from: string; to: string };

// Calendar days are local, including around midnight and clock changes.
export function dayKey(date: Date) {
  if (!Number.isFinite(date.getTime())) return "";
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function FilterMenu({
  id,
  icon,
  title,
  active,
  children,
  onOpen,
}: {
  onOpen?: () => void;
  id: string;
  icon: ReactNode;
  title: string;
  active: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const panel = menu.current;
    if (!open || !panel || !panel.scrollIntoView) return;
    // The calendar may grow by a week when navigating between months.
    const reveal = () => panel.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [open]);
  function close() {
    setOpen(false);
    toggle.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  return (
    <div
      ref={root}
      className="min-w-0 flex-1 @2xl:relative @2xl:flex-none"
      onKeyDown={(e) => {
        if (!["ArrowDown", "ArrowUp"].includes(e.key)) return;
        e.preventDefault();
        if (!open) {
          onOpen?.();
          setOpen(true);
          return;
        }
        const choices = Array.from(root.current!.querySelectorAll<HTMLButtonElement>("[data-choice]"));
        const i = choices.indexOf(document.activeElement as HTMLButtonElement);
        const next = e.key === "ArrowDown" ? i + 1 : i < 1 ? choices.length - 1 : i - 1;
        choices[next % choices.length]?.focus();
      }}
    >
      <button
        type="button"
        ref={toggle}
        aria-expanded={open}
        aria-controls={open ? id + "-menu" : undefined}
        data-testid={id}
        className={cn(
          "flex h-10 w-full min-w-0 items-center gap-2 rounded-xl border px-3 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring @2xl:max-w-48",
          active || open ? "border-brand/50 bg-brand/10 text-brand" : "border-border bg-card hover:border-input hover:bg-accent",
        )}
        onClick={() => {
          if (!open) onOpen?.();
          setOpen(!open);
        }}
        title={title}
      >
        {icon}
        <span className="min-w-0 truncate">{title}</span>
        <ChevronDown className={cn("ms-auto size-3.5 shrink-0 transition-transform duration-200", open && "rotate-180")} />
      </button>
      {open && (
        <div
          ref={menu}
          id={id + "-menu"}
          role="group"
          aria-label={title}
          data-testid={id + "-menu"}
          className="file-filter-menu absolute end-0 top-full z-30 mt-2 max-h-[min(27rem,55vh)] w-76 max-w-full scroll-mb-3 overflow-y-auto overscroll-contain rounded-2xl border border-border bg-popover p-2 text-popover-foreground shadow-xl @2xl:max-w-none"
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}

function Choice({ active, children, onClick }: { active: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      data-choice=""
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-start text-sm transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none",
        active ? "bg-brand/10 font-semibold text-brand" : "hover:bg-accent",
      )}
    >
      {children}
      {active && <Check className="ms-auto size-4 shrink-0" />}
    </button>
  );
}

export function ThreadFilter({ options, selected, onSelect }: { options: { id: string; title: string; count: number }[]; selected: string; onSelect: (id: string) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const matches = options.filter((item) => item.title.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <FilterMenu
      id="file-thread"
      onOpen={() => setQuery("")}
      icon={<Hash className="size-4 shrink-0" />}
      title={options.find((o) => o.id === selected)?.title ?? t("Все треды")}
      active={!!selected}
    >
      {(close) => (
        <>
          <label className="mb-2 flex items-center gap-2 border-b border-border px-3 pb-2 pt-1.5 text-muted-foreground">
            <Search className="size-4 shrink-0" />
            <input
              type="search"
              autoFocus
              placeholder={t("Поиск треда")}
              aria-label={t("Поиск треда")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && matches[0]) {
                  onSelect(matches[0].id);
                  close();
                }
              }}
              className="h-7 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          {matches.map((item) => {
            const Icon = item.id === "*" ? Unlink : item.id ? Hash : Layers;
            return (
              <Choice
                key={item.id}
                active={item.id === selected}
                onClick={() => {
                  onSelect(item.id);
                  close();
                }}
              >
                <Icon className="size-4 shrink-0 opacity-75" />
                <span className="min-w-0 flex-1 truncate" title={item.title}>
                  {item.title}
                </span>
                <span className="text-xs font-normal tabular-nums text-muted-foreground">{item.count}</span>
              </Choice>
            );
          })}
          {!matches.length && <p className="p-4 text-center text-sm text-muted-foreground">{t("Ничего не найдено")}</p>}
        </>
      )}
    </FilterMenu>
  );
}

function Calendar({ value, today, choose }: { value: DateFilter; today: Date; choose: (filter: DateFilter) => void }) {
  const { t, locale } = useI18n();
  const [month, setMonth] = useState(() => (value.period === "custom" ? new Date(value.from + "T12:00") : today));
  const [start, setStart] = useState("");
  const [hover, setHover] = useState("");
  const year = month.getFullYear(),
    m = month.getMonth();
  const first = (new Date(year, m, 1).getDay() + 6) % 7;
  const days = new Date(year, m + 1, 0).getDate();
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "short" });
  const monthLabel = new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(month);
  const fullDate = new Intl.DateTimeFormat(locale, { dateStyle: "long" });
  const from = start || (value.period === "custom" ? value.from : "");
  const to = start ? hover || start : value.period === "custom" ? value.to : "";
  return (
    <div className="mt-2 border-t border-border px-1 pb-1 pt-2">
      <div className="flex items-center justify-between">
        <button type="button" className="rounded-lg p-2 hover:bg-accent" aria-label={t("Предыдущий месяц")} onClick={() => setMonth(new Date(year, m - 1, 1))}>
          <ChevronLeft className="size-4 rtl:rotate-180" />
        </button>
        <span className="text-sm font-semibold capitalize" aria-live="polite">
          {monthLabel}
        </span>
        <button type="button" className="rounded-lg p-2 hover:bg-accent" aria-label={t("Следующий месяц")} onClick={() => setMonth(new Date(year, m + 1, 1))}>
          <ChevronRight className="size-4 rtl:rotate-180" />
        </button>
      </div>
      <p className="my-1 text-center text-xs text-muted-foreground" aria-live="polite">
        {start ? t("Выберите конец периода") : t("Выберите начало периода")}
      </p>
      <div className="grid grid-cols-7 gap-y-0.5 text-center text-xs tabular-nums" onMouseLeave={() => setHover("")}>
        {Array.from({ length: 7 }, (_, i) => (
          <span key={i} className="py-2 text-muted-foreground">
            {weekday.format(new Date(2024, 0, i + 1))}
          </span>
        ))}
        {Array.from({ length: first }, (_, i) => (
          <span key={"pad" + i} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const date = new Date(year, m, i + 1);
          const key = dayKey(date);
          const edge = key === from || key === to;
          const between = (key > from && key < to) || (key > to && key < from);
          return (
            <button
              type="button"
              key={key}
              data-day={key}
              aria-label={fullDate.format(date)}
              aria-pressed={edge || between}
              className={cn(
                "h-8 rounded-lg font-medium transition-colors",
                edge ? "bg-primary text-primary-foreground" : between ? "rounded-none bg-secondary text-secondary-foreground" : "hover:bg-accent",
                key === dayKey(today) && !edge && "ring-1 ring-inset ring-brand/50",
              )}
              onMouseEnter={() => setHover(key)}
              onClick={() => {
                if (!start) {
                  setHover("");
                  setStart(key);
                  return;
                }
                choose({ period: "custom", from: start < key ? start : key, to: start < key ? key : start });
              }}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function DateMenu({ value, today, onSelect }: { value: DateFilter; today: Date; onSelect: (filter: DateFilter) => void }) {
  const { t, locale } = useI18n();
  const labels = { all: t("Все даты"), today: t("Сегодня"), week: t("За 7 дней"), month: t("За 30 дней") };
  const title =
    value.period === "custom"
      ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "2-digit" }).formatRange(new Date(value.from + "T12:00"), new Date(value.to + "T12:00"))
      : labels[value.period];
  return (
    <FilterMenu id="file-period" icon={<CalendarDays className="size-4 shrink-0" />} title={title} active={value.period !== "all"}>
      {(close) => {
        const choose = (next: DateFilter) => {
          onSelect(next);
          close();
        };
        return (
          <>
            <div className="grid grid-cols-2 gap-1">
              {(["all", "today", "week", "month"] as const).map((period) => (
                <Choice key={period} active={period === value.period} onClick={() => choose({ period })}>
                  {labels[period]}
                </Choice>
              ))}
            </div>
            <Calendar value={value} today={today} choose={choose} />
          </>
        );
      }}
    </FilterMenu>
  );
}
