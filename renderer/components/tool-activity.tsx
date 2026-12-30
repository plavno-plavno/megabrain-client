"use client";

import { memo, useState } from "react";
import { ChevronDown, ChevronRight, CircleCheck, CircleX } from "lucide-react";
import type { DialogItem } from "../../src/shared/dialog";
import { cn } from "@/lib/utils";
import { useT, type T } from "@/lib/i18n";
import { SpiralMark } from "@/components/ui/spring-logo";

export type ToolDialogItem = Extract<DialogItem, { kind: "tool" }>;

export type FeedEntry =
  | { readonly kind: "item"; readonly item: DialogItem }
  | { readonly kind: "tool-group"; readonly id: string; readonly tools: readonly ToolDialogItem[] };

/** Completed artifact saves render as standalone ArtifactCard items rather than collapsing into tool activity. */
export function isStandaloneArtifact(it: DialogItem): boolean {
  return it.kind === "tool" && Boolean(it.artifact && it.outcome === "ok");
}

/** Collapse contiguous non-artifact tool events into a single collapsible live-progress entry. */
export function groupDialogItems(items: readonly DialogItem[]): FeedEntry[] {
  const out: FeedEntry[] = [];
  let pending: ToolDialogItem[] = [];
  const flush = () => {
    if (pending.length === 0) return;
    out.push({ kind: "tool-group", id: pending[0]!.id, tools: pending });
    pending = [];
  };
  for (const item of items) {
    if (item.kind === "tool" && !isStandaloneArtifact(item)) {
      if (pending.length && pending[0]!.runId !== item.runId) flush();
      pending.push(item);
      continue;
    }
    flush();
    out.push({ kind: "item", item });
  }
  flush();
  return out;
}

const RAW_TOOL_ID_RE = /^[a-z0-9_.:-]+(@\d+)?$/i;

function formatStepCount(n: number, t: T): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return t("{n} шаг", { n });
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return t("{n} шага", { n });
  return t("{n} шагов", { n });
}

const SUMMARY_PREFIXES = [
  "Читает фрагмент", "Читает файл", "Ищет в документах", "Анализирует таблицу", "Просматривает",
  "Загружает файл", "Разбирает документ", "Сохраняет артефакт", "Запускает агента", "Запрос к",
];

export function formatToolStep(it: ToolDialogItem, t: T, running: boolean): string {
  const rawSummary = it.summary?.trim();
  if (rawSummary && !RAW_TOOL_ID_RE.test(rawSummary)) {
    // The gateway includes filenames and queries in its summaries. Translate only the fixed prefix.
    const full = t(rawSummary);
    if (full !== rawSummary) return full;
    const prefix = SUMMARY_PREFIXES.find((key) => rawSummary.startsWith(key + " ") || rawSummary.startsWith(key + ":"));
    return prefix ? t(prefix) + rawSummary.slice(prefix.length) : rawSummary;
  }
  const base = it.tool.replace(/@\d+$/, "");
  switch (base) {
    case "context.read":
      return t("Читает фрагмент документа");
    case "context.search":
      return t("Ищет в документах");
    case "context.list":
      return t("Просматривает доступные документы");
    case "context.query":
      return t("Анализирует таблицу");
    case "space.read":
    case "fs.read":
      return running ? t("Читает файл") : t("Прочитан файл");
    case "space.list":
    case "fs.list":
      return running ? t("Просматривает файлы") : t("Просмотрены файлы");
    case "space.search":
    case "fs.search":
      return running ? t("Ищет в файлах") : t("Поиск в файлах");
    case "space.save_artifact":
      return running ? t("Сохраняет артефакт") : t("Сохранён артефакт");
    case "fs.upload":
      return running ? t("Загружает файл") : t("Загружен файл");
    case "doc.parse":
      return running ? t("Разбирает документ") : t("Документ разобран");
    case "image.analyze":
      return running ? t("Анализирует изображение") : t("Изображение проанализировано");
    case "web.fetch":
      return running ? t("Загружает веб-страницу") : t("Страница загружена");
    case "skill.load":
      return running ? t("Загружает навык") : t("Навык загружен");
    case "run_agent":
      return running ? t("Запускает агента") : t("Агент выполнен");
    case "list_agents":
      return running ? t("Проверяет доступных агентов") : t("Проверены доступные агенты");
    case "workspace_lookup":
      return t("Пространства и участники");
    case "workspace_apply":
      return t("Изменения в пространстве");
    case "create_task":
      return running ? t("Настраивает поручение") : t("Настройка поручения");
    case "list_tasks":
      return t("Список поручений");
    case "list_task_sources":
      return t("Источники для поручений");
    case "control_task":
      return t("Управление поручением");
    case "create_watch":
      return running ? t("Настраивает наблюдение") : t("Настроено наблюдение");
    case "page.create":
      return running ? t("Создаёт страницу") : t("Страница создана");
    default:
      if (base.startsWith("mcp:")) {
        const server = base.slice(4).split(/[./]/)[0] || base.slice(4);
        return `${t("Запрос к")} ${server}`;
      }
      return base;
  }
}

type ToolOutcome = "running" | "ok" | "failed" | "denied" | "rejected" | "cancelled";

function resolveGroupOutcome(tools: readonly ToolDialogItem[]): ToolOutcome {
  if (tools.some((x) => x.outcome === undefined)) return "running";
  for (let i = tools.length - 1; i >= 0; i--) {
    const o = tools[i]!.outcome;
    if (o && o !== "ok") return o;
  }
  return "ok";
}

interface GroupedStep {
  readonly label: string;
  readonly tool: string;
  readonly count: number;
  readonly outcome: ToolOutcome;
}

function deduplicateSteps(tools: readonly ToolDialogItem[], t: T): GroupedStep[] {
  const out: GroupedStep[] = [];
  for (const it of tools) {
    const running = it.outcome === undefined;
    const label = formatToolStep(it, t, running);
    const outcome: ToolOutcome = it.outcome ?? "running";
    const prev = out[out.length - 1];
    if (prev && prev.label === label && prev.tool === it.tool) {
      out[out.length - 1] = {
        ...prev,
        count: prev.count + 1,
        outcome: prev.outcome === "running" || outcome === "running" ? "running" : outcome !== "ok" ? outcome : prev.outcome,
      };
    } else {
      out.push({ label, tool: it.tool, count: 1, outcome });
    }
  }
  return out;
}

function StepIcon({ outcome }: { outcome: ToolOutcome }) {
  if (outcome === "running") return <SpiralMark spin className="h-3.5 w-3.5 shrink-0" />;
  if (outcome === "ok") return <CircleCheck className="h-3.5 w-3.5 shrink-0 text-success" />;
  return <CircleX className="h-3.5 w-3.5 shrink-0 text-danger" />;
}

/** Claude-style single-line live progress indicator collapsing a sequence of background tool calls. */
export const ToolActivityLine = memo(function ToolActivityLine({
  tools,
  testId,
  className,
}: {
  tools: readonly ToolDialogItem[];
  testId: "thread-tool" | "tool";
  className?: string;
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);

  if (tools.length === 0) return null;

  const outcome = resolveGroupOutcome(tools);
  const running = outcome === "running";
  const steps = deduplicateSteps(tools, t);

  let headline: string;
  if (running) {
    let activeTool = tools[tools.length - 1]!;
    for (let i = tools.length - 1; i >= 0; i--) {
      if (tools[i]!.outcome === undefined) {
        activeTool = tools[i]!;
        break;
      }
    }
    const activeLabel = formatToolStep(activeTool, t, true);
    headline = tools.length > 1 ? `${activeLabel} · ${t("шаг {n}", { n: tools.length })}` : activeLabel;
  } else if (steps.length === 1) {
    const only = steps[0]!;
    headline = tools.length > 1 ? `${only.label} · ${formatStepCount(tools.length, t)}` : only.label;
  } else {
    const trail = steps.map((s) => (s.count > 1 ? `${s.label} ×${s.count}` : s.label)).join(" → ");
    headline = `${t("Выполнено {n}", { n: formatStepCount(tools.length, t) })} · ${trail}`;
  }

  const errorSuffix =
    outcome !== "running" && outcome !== "ok"
      ? ` — ${t({ failed: "ошибка", denied: "запрещено", rejected: "отклонено", cancelled: "отменено" }[outcome])}`
      : "";

  return (
    <div className={cn("anim-fade", className)}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        data-testid={testId}
        data-outcome={outcome}
        className="flex max-w-full items-center gap-2 rounded-md py-0.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
      >
        <StepIcon outcome={outcome} />
        <span className="min-w-0 truncate">
          {headline}
          {errorSuffix}
        </span>
        {expanded ? <ChevronDown className="h-3 w-3 shrink-0 opacity-70" /> : <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />}
      </button>
      {expanded ? (
        <div
          data-testid={`${testId}-details`}
          className="ms-1.5 mt-1 space-y-1 border-s border-border ps-3 text-[11px] text-muted-foreground"
        >
          {steps.map((s, idx) => (
            <div key={`${s.tool}-${idx}`} data-testid={`${testId}-step`} data-outcome={s.outcome} className="flex items-center gap-2">
              <StepIcon outcome={s.outcome} />
              <span className="truncate">{s.label}</span>
              {s.count > 1 ? <span className="shrink-0 rounded bg-accent px-1.5 py-0.5 font-mono text-[10px]">×{s.count}</span> : null}
              <span className="ms-auto shrink-0 font-mono text-[10px] opacity-60">{s.tool}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}, (prev, next) =>
  prev.testId === next.testId &&
  prev.className === next.className &&
  prev.tools.length === next.tools.length &&
  prev.tools.every((item, i) => item === next.tools[i]),
);
