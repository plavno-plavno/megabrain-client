"use client";
import { ShareButton } from "./file-sharing";

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Download, ExternalLink, Search, Table2, X } from "lucide-react";
import type { ContextLevel, ContextTableResponse, PreviewAnchor, TablePreviewSheet, TabularCellValue } from "../../src/shared/context";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { findQueryRangesFromTerms, HighlightedText, splitQueryTerms } from "@/lib/search-highlight";
import { cn, fileName } from "@/lib/utils";
import { ContextMetaBadges } from "@/components/context-meta-badges";
import { usePagePreviewOccluded } from "@/components/page-preview-occlusion";
import { TableVirtualSpacer } from "@/components/virtual-spacer";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

const TABLE_ROW_HEIGHT_PX = 36;
const TABLE_OVERSCAN = 10;
const TABLE_DEFAULT_VIEWPORT_PX = 480;
const TABLE_VIRTUALIZE_THRESHOLD = 40;

type TableLoadState =
  | { status: "loading" }
  | { status: "ready"; data: ContextTableResponse }
  | { status: "error"; code: string };

function formatCellValue(value: TabularCellValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function sheetNameMatches(sheetName: string, target: string): boolean {
  if (sheetName === target) return true;
  return sheetName.trim().toLowerCase() === target.trim().toLowerCase();
}

function findInitialSheetIndex(sheets: readonly TablePreviewSheet[], anchor: PreviewAnchor | undefined): number {
  if (sheets.length === 0) return 0;
  if (anchor?.kind === "table" && anchor.sheet) {
    const exact = sheets.findIndex((s) => s.name === anchor.sheet);
    if (exact >= 0) return exact;
    const insensitive = sheets.findIndex((s) => sheetNameMatches(s.name, anchor.sheet));
    if (insensitive >= 0) return insensitive;
  }
  return 0;
}

function fallbackFormatLabel(path: string): string {
  const ext = fileName(path).split(".").pop()?.toUpperCase();
  if (ext === "XLSX" || ext === "CSV" || ext === "TSV") return ext;
  return "TABLE";
}

function tableErrorMessage(code: string, t: ReturnType<typeof useT>): string {
  if (code === "too_large") return t("Таблица слишком большая для предпросмотра.");
  if (code === "forbidden") return t("Нет доступа к этой таблице.");
  return t("Не удалось загрузить таблицу.");
}

export interface TablePreviewPaneProps {
  readonly path: string;
  readonly spaceId?: string;
  readonly sourceScope?: string;
  readonly versionId?: string;
  readonly threadId?: string;
  readonly conversationId?: string;
  readonly anchor?: PreviewAnchor;
  readonly highlightQuery?: string;
  readonly verified?: boolean;
  readonly contextLevel?: ContextLevel;
  readonly departmentName?: string;
  readonly expiresAt?: string;
  readonly expired?: boolean;
  readonly onClose: () => void;
  readonly onOpenExternal?: () => void;
  readonly onSave?: () => void;
}

/**
 * Inline tabular preview (`.xlsx`, `.csv`, `.tsv`) inside the 60% right-hand split pane (`w-[60%]`, NO modals/popups per AGENTS.md).
 * Renders parsed sheets received from `space.readTable` with sheet tabs, row filtering, 1-based row numbers,
 * citation row/column highlighting, and zero inline `style="..."` (strict CSP `style-src 'self'`).
 */
export function TablePreviewPane({
  path,
  spaceId,
  sourceScope,
  versionId,
  threadId,
  conversationId,
  anchor,
  highlightQuery,
  verified,
  contextLevel,
  departmentName,
  expiresAt,
  expired,
  onClose,
  onOpenExternal,
  onSave,
}: TablePreviewPaneProps) {
  const t = useT();
  const occluded = usePagePreviewOccluded();
  const gridScrollRef = useRef<HTMLDivElement>(null);

  const [state, setState] = useState<TableLoadState>({ status: "loading" });
  const [activeSheetIndex, setActiveSheetIndex] = useState<number>(0);
  const [filterQuery, setFilterQuery] = useState<string>("");
  const deferredFilterQuery = useDeferredValue(filterQuery);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(TABLE_DEFAULT_VIEWPORT_PX);
  const scrollRafRef = useRef<number | null>(null);

  const tableAnchor = anchor?.kind === "table" ? anchor : undefined;
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || occluded) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [occluded, onClose]);

  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    setFilterQuery("");
    const hasOpts = Boolean(sourceScope || versionId || threadId || conversationId);
    const req = hasOpts
      ? api()?.readSpaceTable?.(path, spaceId, {
          ...(sourceScope ? { sourceScope } : {}),
          ...(versionId ? { versionId } : {}),
          ...(threadId ? { threadId } : {}),
          ...(conversationId ? { conversationId } : {}),
        })
      : api()?.readSpaceTable?.(path, spaceId);
    if (!req) {
      setState({ status: "error", code: "unavailable" });
      return undefined;
    }
    void req.then(
      (res) => {
        if (cancelled) return;
        if (res.ok) {
          setActiveSheetIndex(findInitialSheetIndex(res.value.sheets, anchorRef.current));
          setState({ status: "ready", data: res.value });
        } else {
          setState({ status: "error", code: res.error.code });
        }
      },
      () => {
        if (!cancelled) setState({ status: "error", code: "failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [conversationId, path, sourceScope, spaceId, threadId, versionId]);

  const sheets = useMemo(() => (state.status === "ready" ? state.data.sheets : []), [state]);

  // Auto-select sheet when workbook loads or citation anchor changes.
  useEffect(() => {
    if (state.status !== "ready") return;
    setActiveSheetIndex(findInitialSheetIndex(state.data.sheets, anchor));
    if (anchor?.kind === "table") {
      setFilterQuery("");
    }
  }, [state, anchor]);

  const safeSheetIndex = sheets.length > 0 ? Math.min(Math.max(0, activeSheetIndex), sheets.length - 1) : 0;
  const activeSheet = sheets[safeSheetIndex];

  const isSheetHighlighted = Boolean(
    tableAnchor && activeSheet && sheetNameMatches(activeSheet.name, tableAnchor.sheet),
  );
  const highlightRowStart = isSheetHighlighted ? tableAnchor?.rowStart : undefined;
  const highlightRowEnd =
    isSheetHighlighted && tableAnchor?.rowStart !== undefined
      ? Math.max(tableAnchor.rowStart, tableAnchor.rowEnd ?? tableAnchor.rowStart)
      : undefined;
  const highlightColLower =
    isSheetHighlighted && tableAnchor?.col?.trim() ? tableAnchor.col.trim().toLowerCase() : null;

  const filterTrimmed = deferredFilterQuery.trim();
  const activeHighlightTerm = filterTrimmed || (highlightQuery ?? "").trim();
  const highlightTerms = useMemo(() => splitQueryTerms(activeHighlightTerm), [activeHighlightTerm]);

  const visibleRows = useMemo(() => {
    if (!activeSheet) return [] as Array<{ readonly rowNum: number; readonly row: Record<string, TabularCellValue> }>;
    const needle = filterTrimmed.toLowerCase();
    const out: Array<{ readonly rowNum: number; readonly row: Record<string, TabularCellValue> }> = [];
    for (let i = 0; i < activeSheet.rows.length; i += 1) {
      const row = activeSheet.rows[i];
      if (!row) continue;
      const rowNum = i + 1;
      if (!needle) {
        out.push({ rowNum, row });
        continue;
      }
      const matched = activeSheet.columns.some((col) => formatCellValue(row[col]).toLowerCase().includes(needle));
      if (matched) out.push({ rowNum, row });
    }
    return out;
  }, [activeSheet, filterTrimmed]);

  // Measure viewport height via ResizeObserver (fallback to TABLE_DEFAULT_VIEWPORT_PX when 0 in jsdom).
  useEffect(() => {
    const el = gridScrollRef.current;
    if (!el) return;
    const syncHeight = () => {
      const h = el.clientHeight;
      setViewportHeight(h > 0 ? h : TABLE_DEFAULT_VIEWPORT_PX);
    };
    syncHeight();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [state.status]);

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(scrollRafRef.current);
      }
    },
    [],
  );

  const handleGridScroll = useCallback(() => {
    const el = gridScrollRef.current;
    if (!el) return;
    if (typeof requestAnimationFrame !== "function") {
      setScrollTop(el.scrollTop);
      return;
    }
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (gridScrollRef.current) setScrollTop(gridScrollRef.current.scrollTop);
    });
  }, []);

  // Reset scroll to top on sheet or filter change (unless citation anchor positions us explicitly).
  useEffect(() => {
    if (highlightRowStart !== undefined) return;
    setScrollTop(0);
    if (gridScrollRef.current) gridScrollRef.current.scrollTop = 0;
  }, [safeSheetIndex, filterTrimmed, highlightRowStart]);

  // Auto-scroll first highlighted row into view (and shift virtual window immediately) when citation points to a row range.
  useEffect(() => {
    if (state.status !== "ready" || highlightRowStart === undefined) return;
    const targetIdx = visibleRows.findIndex((r) => r.rowNum >= highlightRowStart);
    if (targetIdx >= 0) {
      const targetTop = Math.max(0, targetIdx * TABLE_ROW_HEIGHT_PX - Math.floor(viewportHeight / 2));
      setScrollTop(targetTop);
      if (gridScrollRef.current) {
        gridScrollRef.current.scrollTop = targetTop;
      }
    }
    const raf =
      typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 0);
    raf(() => {
      const firstRow = gridScrollRef.current?.querySelector<HTMLElement>('tr[data-row-highlighted="true"]');
      firstRow?.scrollIntoView?.({ block: "center" });
    });
  }, [state, safeSheetIndex, highlightRowStart, highlightRowEnd, visibleRows, viewportHeight]);

  const shouldVirtualize = visibleRows.length > TABLE_VIRTUALIZE_THRESHOLD;
  const { windowRows, topSpacerPx, bottomSpacerPx } = useMemo(() => {
    if (!shouldVirtualize) {
      return { windowRows: visibleRows, topSpacerPx: 0, bottomSpacerPx: 0 };
    }
    const total = visibleRows.length;
    const firstVisible = Math.floor(Math.max(0, scrollTop) / TABLE_ROW_HEIGHT_PX);
    const visibleCount = Math.ceil(Math.max(TABLE_ROW_HEIGHT_PX, viewportHeight) / TABLE_ROW_HEIGHT_PX);
    const startIdx = Math.max(0, firstVisible - TABLE_OVERSCAN);
    const endIdx = Math.min(total, firstVisible + visibleCount + TABLE_OVERSCAN);
    return {
      windowRows: visibleRows.slice(startIdx, endIdx),
      topSpacerPx: startIdx * TABLE_ROW_HEIGHT_PX,
      bottomSpacerPx: Math.max(0, (total - endIdx) * TABLE_ROW_HEIGHT_PX),
    };
  }, [scrollTop, shouldVirtualize, viewportHeight, visibleRows]);

  const formatLabel = state.status === "ready" ? state.data.format.toUpperCase() : fallbackFormatLabel(path);

  return (
    <aside
      aria-label={fileName(path)}
      data-testid="file-preview-pane"
      data-preview-kind="table"
      data-table-format={formatLabel.toLowerCase()}
      data-active-sheet={activeSheet?.name ?? ""}
      className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-s border-border bg-card"
    >
      {/* Header */}
      <div className="flex max-h-[45%] shrink-0 flex-wrap items-center justify-between gap-2 overflow-y-auto border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex flex-wrap items-center gap-2">
            <Table2 className="h-4 w-4 shrink-0 text-brand" />
            <h2 className="truncate text-sm font-semibold tracking-tight" data-testid="md-preview-title">
              {fileName(path)}
            </h2>
            <span
              className="shrink-0 rounded-full bg-accent px-2 py-0.5 font-mono text-[11px] uppercase text-muted-foreground"
              data-testid="table-format-badge"
            >
              {formatLabel}
            </span>
            <ContextMetaBadges
              level={contextLevel}
              scope={sourceScope}
              departmentName={departmentName}
              verified={verified ?? (state.status === "ready" ? state.data.verified : undefined)}
              expiresAt={expiresAt ?? (state.status === "ready" ? state.data.expiresAt : undefined)}
              expired={expired}
              showExpiryDate
            />
            {activeSheet ? (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums" data-testid="table-summary">
                {t("{rows} строк · {cols} колонок", {
                  rows: activeSheet.totalRows,
                  cols: activeSheet.columns.length,
                })}
              </span>
            ) : null}
          </div>
          <p className="truncate text-xs text-muted-foreground" title={path} data-testid="md-preview-path">
            {path}
          </p>
        </div>

        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
          {onOpenExternal ? (
            <Button variant="outline" onClick={onOpenExternal} data-testid="md-preview-open-external" className="h-8 px-2.5 text-xs">
              <ExternalLink className="h-3.5 w-3.5" /> {t("Открыть в системе")}
            </Button>
          ) : null}
          {onSave && !sourceScope && !versionId && <ShareButton path={path} spaceId={spaceId}/>}
          {onSave ? (
            <Button variant="outline" onClick={onSave} data-testid="md-preview-save" className="h-8 px-2.5 text-xs">
              <Download className="h-3.5 w-3.5" /> {t("Сохранить")}
            </Button>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            data-testid="md-preview-close"
            title={t("Закрыть")}
            aria-label={t("Закрыть")}
            className="rounded-full p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Sheet tabs & row filter bar */}
      {state.status === "ready" && sheets.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-4 py-2">
          <div
            role="tablist"
            aria-label={t("Листы таблицы")}
            data-testid="table-sheet-tabs"
            className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
          >
            {sheets.map((sheet, idx) => {
              const selected = idx === safeSheetIndex;
              return (
                <button
                  key={`${idx}-${sheet.name}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid="table-sheet-tab"
                  data-sheet-name={sheet.name}
                  onClick={() => setActiveSheetIndex(idx)}
                  className={cn(
                    "inline-flex h-7 max-w-48 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
                    selected
                      ? "border-brand/40 bg-brand/10 font-medium text-brand"
                      : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <span className="truncate">{sheet.name}</span>
                  <span className="shrink-0 font-mono text-[10px] opacity-75 tabular-nums">{sheet.totalRows}</span>
                </button>
              );
            })}
          </div>

          <div className="relative flex w-56 max-w-full shrink-0 items-center">
            <Search className="pointer-events-none absolute start-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && filterQuery) {
                  e.preventDefault();
                  e.stopPropagation();
                  setFilterQuery("");
                }
              }}
              placeholder={t("Фильтр по строкам…")}
              aria-label={t("Фильтр по строкам…")}
              data-testid="table-filter-input"
              className="h-7 w-full rounded-lg border border-input bg-background ps-8 pe-7 text-xs outline-none focus:border-foreground/50"
            />
            {filterQuery ? (
              <button
                type="button"
                onClick={() => setFilterQuery("")}
                aria-label={t("Очистить фильтр")}
                data-testid="table-filter-clear"
                className="absolute end-1.5 rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Table body */}
      <div
        ref={gridScrollRef}
        onScroll={handleGridScroll}
        data-testid="table-preview-pane"
        className="min-h-0 flex-1 overflow-auto bg-background/60"
      >
        {state.status === "loading" ? (
          <div className="flex h-full items-center justify-center py-8" data-testid="md-preview-loading">
            <SpiralMark spin className="h-5 w-5" />
          </div>
        ) : state.status === "error" ? (
          <p className="px-6 py-5 text-sm text-danger" data-testid="md-preview-error">
            {tableErrorMessage(state.code, t)}
          </p>
        ) : !activeSheet || (activeSheet.columns.length === 0 && activeSheet.rows.length === 0) ? (
          <p className="px-6 py-5 text-sm text-muted-foreground" data-testid="table-empty">
            {t("Лист пуст.")}
          </p>
        ) : (
          <table className="w-full border-collapse text-start text-xs" data-testid="table-grid">
            <thead className="sticky top-0 z-10 bg-muted">
              <tr className="border-b border-border">
                <th
                  scope="col"
                  className="w-10 border-e border-border px-2.5 py-2 text-end font-mono text-[11px] font-medium text-muted-foreground"
                >
                  #
                </th>
                {activeSheet.columns.map((col, colIdx) => {
                  const isColHi = highlightColLower !== null && col.trim().toLowerCase() === highlightColLower;
                  return (
                    <th
                      key={`${colIdx}-${col}`}
                      scope="col"
                      data-col-name={col}
                      data-col-highlighted={isColHi ? "true" : undefined}
                      title={col}
                      className={cn(
                        "max-w-64 truncate border-e border-border/60 px-3 py-2 text-start font-semibold last:border-e-0",
                        isColHi ? "bg-brand/15 text-brand" : "text-foreground",
                      )}
                    >
                      {col}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {visibleRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={activeSheet.columns.length + 1}
                    data-testid="table-filter-empty"
                    className="px-4 py-8 text-center text-sm text-muted-foreground"
                  >
                    {filterTrimmed ? t("Совпадений не найдено.") : t("Лист пуст.")}
                  </td>
                </tr>
              ) : (
                <>
                  <TableVirtualSpacer heightPx={topSpacerPx} colSpan={activeSheet.columns.length + 1} position="top" />
                  {windowRows.map(({ row, rowNum }) => {
                    const isRowHi =
                      highlightRowStart !== undefined &&
                      highlightRowEnd !== undefined &&
                      rowNum >= highlightRowStart &&
                      rowNum <= highlightRowEnd;
                    return (
                      <tr
                        key={rowNum}
                        data-testid="table-row"
                        data-row-number={String(rowNum)}
                        data-row-highlighted={isRowHi ? "true" : undefined}
                        className={cn(
                          "vtable-row transition-colors",
                          isRowHi ? "bg-amber-400/15 hover:bg-amber-400/20" : "hover:bg-accent/40",
                        )}
                      >
                        <td className="border-e border-border/60 px-2.5 py-1.5 text-end font-mono text-[11px] text-muted-foreground tabular-nums select-none">
                          {rowNum}
                        </td>
                        {activeSheet.columns.map((col, colIdx) => {
                          const raw = row[col];
                          const cellText = formatCellValue(raw);
                          const isNumeric = typeof raw === "number";
                          const isColHi = highlightColLower !== null && col.trim().toLowerCase() === highlightColLower;
                          const ranges = highlightTerms.length > 0 && cellText ? findQueryRangesFromTerms(cellText, highlightTerms) : [];
                          return (
                            <td
                              key={`${rowNum}-${colIdx}`}
                              data-col-name={col}
                              data-col-highlighted={isColHi ? "true" : undefined}
                              dir="auto"
                              className={cn(
                                "max-w-72 truncate border-e border-border/40 px-3 py-1.5 align-middle last:border-e-0",
                                isNumeric && "font-mono tabular-nums",
                                isRowHi && isColHi ? "bg-amber-400/25 font-medium" : isColHi ? "bg-brand/5" : undefined,
                              )}
                            >
                              {ranges.length > 0 ? <HighlightedText text={cellText} ranges={ranges} /> : cellText}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                  <TableVirtualSpacer heightPx={bottomSpacerPx} colSpan={activeSheet.columns.length + 1} position="bottom" />
                </>
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* Truncated footer notice */}
      {state.status === "ready" && activeSheet?.truncated ? (
        <div
          data-testid="table-truncated-notice"
          className="shrink-0 border-t border-border bg-muted/40 px-4 py-2 text-xs text-muted-foreground"
        >
          {t("Показаны первые {shown} из {total} строк", {
            shown: activeSheet.rows.length,
            total: activeSheet.totalRows,
          })}
        </div>
      ) : null}
    </aside>
  );
}
