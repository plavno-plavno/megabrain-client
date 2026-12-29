"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  FileText,
  FolderKanban,
  Hash,
  MessageSquare,
  RotateCw,
  Search,
  TriangleAlert,
  Users,
  X,
} from "lucide-react";
import { api, type SearchHit, type SearchHitKind, type SearchTotalByCategory } from "@/lib/api";
import { useI18n } from "@/lib/i18n";
import { HighlightedText, splitHighlights } from "@/lib/search-highlight";
import { cn } from "@/lib/utils";
import { usePagePreviewOcclude } from "@/components/page-preview-occlusion";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";
import { Noli } from "@/components/ui/noli";

export { splitHighlights };

export const SEARCH_DEBOUNCE_MS = 180;
const PAGE_LIMIT = 20;

export type SearchCategory = "all" | "chats" | "spaces" | "files";

const CATEGORY_TABS: readonly {
  readonly id: SearchCategory;
  readonly label: string;
  readonly types?: readonly SearchHitKind[];
}[] = [
  { id: "all", label: "Все" },
  { id: "chats", label: "Чаты", types: ["conversation", "personal_message"] },
  { id: "spaces", label: "Пространства и треды", types: ["space", "thread", "thread_message"] },
  { id: "files", label: "Файлы", types: ["file"] },
];

type GroupKey = "spaces" | "chats" | "threads" | "files";

const GROUP_ORDER: readonly { readonly key: GroupKey; readonly label: string }[] = [
  { key: "spaces", label: "Пространства" },
  { key: "chats", label: "Чаты" },
  { key: "threads", label: "Треды" },
  { key: "files", label: "Файлы и артефакты" },
];

function groupOfKind(kind: SearchHitKind): GroupKey {
  switch (kind) {
    case "space":
      return "spaces";
    case "conversation":
    case "personal_message":
      return "chats";
    case "thread":
    case "thread_message":
      return "threads";
    case "file":
      return "files";
  }
}

function categoryCount(totals: SearchTotalByCategory | null, id: SearchCategory): number | null {
  if (!totals) return null;
  switch (id) {
    case "all":
      return totals.spaces + totals.chats + totals.threads + totals.files;
    case "chats":
      return totals.chats;
    case "spaces":
      return totals.spaces + totals.threads;
    case "files":
      return totals.files;
  }
}

function HitIcon({ kind }: { kind: SearchHitKind }) {
  switch (kind) {
    case "space":
      return <Users className="h-4 w-4 shrink-0 text-brand" />;
    case "conversation":
    case "personal_message":
      return <MessageSquare className="h-4 w-4 shrink-0 text-info" />;
    case "thread":
    case "thread_message":
      return <Hash className="h-4 w-4 shrink-0 text-info" />;
    case "file":
      return <FileText className="h-4 w-4 shrink-0 text-warning" />;
  }
}

function formatHitDate(iso: string, locale: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

function hitContextMeta(hit: SearchHit): string | null {
  if (hit.kind === "file") {
    return hit.spaceTitle ? `${hit.spaceTitle} · ${hit.filePath ?? ""}` : (hit.filePath ?? null);
  }
  if (hit.kind === "thread" || hit.kind === "thread_message") {
    if (hit.spaceTitle && hit.threadTitle && hit.kind === "thread_message") {
      return `${hit.spaceTitle} · ${hit.threadTitle}`;
    }
    return hit.spaceTitle ?? hit.threadTitle ?? null;
  }
  if (hit.kind === "personal_message") {
    return hit.conversationTitle ?? null;
  }
  return null;
}

export interface WorkspaceSearchPaletteProps {
  open: boolean;
  online: boolean;
  activeSpaceId?: string | null;
  activeSpaceTitle?: string | null;
  onClose: () => void;
  onSelect: (hit: SearchHit, query: string) => void;
}

/**
 * Global workspace search command palette (`Cmd/Ctrl+K` or sidebar Search button).
 * Occludes native HTML `WebContentsView` synchronously via `usePagePreviewOcclude(open)`.
 * Renders server-highlighted snippets strictly via safe React `<mark>` spans without raw HTML.
 */
export function WorkspaceSearchPalette({
  open,
  online,
  activeSpaceId,
  activeSpaceTitle,
  onClose,
  onSelect,
}: WorkspaceSearchPaletteProps) {
  const { t, locale } = useI18n();
  usePagePreviewOcclude(open);

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SearchCategory>("all");
  const [onlyCurrentSpace, setOnlyCurrentSpace] = useState(false);
  const [hits, setHits] = useState<readonly SearchHit[]>([]);
  const [completedQuery, setCompletedQuery] = useState("");
  const [totalByCategory, setTotalByCategory] = useState<SearchTotalByCategory | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<{ code: string; message: string } | null>(null);
  const [revokedNotice, setRevokedNotice] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const seqRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastSpaceIdRef = useRef<string | null | undefined>(activeSpaceId);

  const clearDebounce = useCallback(() => {
    if (debounceRef.current !== undefined) {
      clearTimeout(debounceRef.current);
      debounceRef.current = undefined;
    }
  }, []);

  const executeSearch = useCallback(
    (opts: { query: string; category: SearchCategory; onlyCurrentSpace: boolean; offset: number; append: boolean; spaceId?: string | null }) => {
      clearDebounce();
      const trimmed = opts.query.trim();
      if (!trimmed) {
        seqRef.current += 1;
        setHits([]);
        setTotalByCategory(null);
        setHasMore(false);
        setLoading(false);
        setLoadingMore(false);
        setError(null);
        setActiveIndex(0);
        return;
      }
      if (!online) {
        seqRef.current += 1;
        setLoading(false);
        setLoadingMore(false);
        setError({ code: "offline", message: t("Нет связи с сервером — поиск временно недоступен.") });
        return;
      }
      const searchFn = api()?.searchWorkspace;
      if (!searchFn) {
        seqRef.current += 1;
        setLoading(false);
        setLoadingMore(false);
        setError({ code: "unavailable", message: t("Поиск временно недоступен.") });
        return;
      }

      const seq = ++seqRef.current;
      const tab = CATEGORY_TABS.find((c) => c.id === opts.category);
      const scopedSpaceId = opts.onlyCurrentSpace && opts.spaceId ? opts.spaceId : undefined;

      if (opts.append) setLoadingMore(true);
      else setLoading(true);
      setError(null);

      void searchFn({
        query: trimmed,
        ...(tab?.types ? { types: [...tab.types] } : {}),
        ...(scopedSpaceId ? { spaceId: scopedSpaceId } : {}),
        limit: PAGE_LIMIT,
        offset: opts.offset,
      }).then(
        (res) => {
          if (seq !== seqRef.current) return;
          setLoading(false);
          setLoadingMore(false);
          if (!res.ok) {
            const msg =
              res.error.code === "offline" || res.error.code === "unavailable"
                ? t("Нет связи с сервером — поиск временно недоступен.")
                : res.error.message || t("Не удалось выполнить поиск.");
            setError({ code: res.error.code, message: msg });
            return;
          }
          setCompletedQuery(trimmed);
          setTotalByCategory(res.value.totalByCategory);
          setHasMore(res.value.hasMore);
          if (opts.append) {
            setHits((prev) => {
              const seen = new Set(prev.map((x) => x.id));
              const next = [...prev];
              for (const h of res.value.hits) {
                if (!seen.has(h.id)) {
                  seen.add(h.id);
                  next.push(h);
                }
              }
              return next;
            });
          } else {
            setHits(res.value.hits);
            setActiveIndex(0);
          }
        },
        () => {
          if (seq !== seqRef.current) return;
          setLoading(false);
          setLoadingMore(false);
          setError({ code: "failed", message: t("Не удалось выполнить поиск.") });
        },
      );
    },
    [clearDebounce, online, t],
  );

  // Focus input when palette opens; clear pending debounce when it closes.
  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    } else {
      clearDebounce();
    }
  }, [clearDebounce, open]);

  // Reset current-space toggle if user leaves the space or switches to another space.
  useEffect(() => {
    if (lastSpaceIdRef.current !== activeSpaceId) {
      lastSpaceIdRef.current = activeSpaceId;
      if (!activeSpaceId) {
        setOnlyCurrentSpace(false);
      }
      setRevokedNotice(null);
    }
  }, [activeSpaceId]);

  // Capture-phase Escape handler so `FileContentPane` underneath sees `e.defaultPrevented === true`
  // in addition to `occluded === true` and never closes underneath the palette.
  useEffect(() => {
    if (!open) return;
    const onCaptureKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onCaptureKey, true);
    return () => window.removeEventListener("keydown", onCaptureKey, true);
  }, [onClose, open]);

  const eventStateRef = useRef({ activeSpaceId, category, clearDebounce, executeSearch, onClose, open, query, t });
  eventStateRef.current = { activeSpaceId, category, clearDebounce, executeSearch, onClose, open, query, t };

  // Reset current-space scope filter if the active space is revoked, and clear state on sign-out.
  // Keep a single stable IPC subscription across typing, tab switches, and space navigation.
  useEffect(() => {
    const a = api();
    if (!a?.onEvent) return;
    return a.onEvent((e) => {
      const st = eventStateRef.current;
      if (e.kind === "status" && e.status.session.state !== "signed_in") {
        st.clearDebounce();
        seqRef.current += 1;
        setQuery("");
        setHits([]);
        setTotalByCategory(null);
        setHasMore(false);
        setLoading(false);
        setLoadingMore(false);
        setError(null);
        setRevokedNotice(null);
        setOnlyCurrentSpace(false);
        st.onClose();
        return;
      }
      if (e.kind === "space.revoked" && e.reason !== "role_changed") {
        if (st.activeSpaceId && e.spaceId === st.activeSpaceId) {
          setOnlyCurrentSpace(false);
          setRevokedNotice(st.t("Доступ к пространству отозван — фильтр сброшен."));
          if (st.open && st.query.trim()) {
            st.executeSearch({ query: st.query, category: st.category, onlyCurrentSpace: false, offset: 0, append: false, spaceId: null });
          }
        }
      }
    });
  }, []);

  useEffect(() => clearDebounce, [clearDebounce]);

  const scheduleQuerySearch = (nextQuery: string) => {
    setQuery(nextQuery);
    setCompletedQuery("");
    clearDebounce();
    if (!nextQuery.trim()) {
      executeSearch({ query: "", category, onlyCurrentSpace, offset: 0, append: false, spaceId: activeSpaceId });
      return;
    }
    debounceRef.current = setTimeout(() => {
      debounceRef.current = undefined;
      executeSearch({ query: nextQuery, category, onlyCurrentSpace, offset: 0, append: false, spaceId: activeSpaceId });
    }, SEARCH_DEBOUNCE_MS);
  };

  const handleCategoryChange = (nextCategory: SearchCategory) => {
    setCategory(nextCategory);
    setActiveIndex(0);
    if (query.trim()) {
      executeSearch({ query, category: nextCategory, onlyCurrentSpace, offset: 0, append: false, spaceId: activeSpaceId });
    }
  };

  const handleScopeToggle = (checked: boolean) => {
    setOnlyCurrentSpace(checked);
    setRevokedNotice(null);
    setActiveIndex(0);
    if (query.trim()) {
      executeSearch({ query, category, onlyCurrentSpace: checked, offset: 0, append: false, spaceId: activeSpaceId });
    }
  };

  const handleRetry = () => {
    executeSearch({ query, category, onlyCurrentSpace, offset: 0, append: false, spaceId: activeSpaceId });
  };

  const handleLoadMore = () => {
    if (loadingMore || loading || !hasMore) return;
    executeSearch({ query, category, onlyCurrentSpace, offset: hits.length, append: true, spaceId: activeSpaceId });
  };

  const { groups, orderedHits } = useMemo(() => {
    if (category !== "all") {
      return {
        groups: hits.length > 0 ? [{ key: "flat" as const, label: null as string | null, items: hits }] : [],
        orderedHits: hits,
      };
    }
    const buckets: Record<GroupKey, SearchHit[]> = { spaces: [], chats: [], threads: [], files: [] };
    for (const h of hits) buckets[groupOfKind(h.kind)].push(h);
    const nonEmpty: { key: GroupKey; label: string; items: SearchHit[] }[] = [];
    const flat: SearchHit[] = [];
    for (const g of GROUP_ORDER) {
      const items = buckets[g.key];
      if (items.length > 0) {
        nonEmpty.push({ key: g.key, label: g.label, items });
        flat.push(...items);
      }
    }
    return { groups: nonEmpty, orderedHits: flat };
  }, [category, hits]);

  const safeActiveIndex = orderedHits.length > 0 ? Math.min(activeIndex, orderedHits.length - 1) : 0;

  // Scroll active result into view when navigating with arrow keys.
  useEffect(() => {
    if (!open || orderedHits.length === 0) return;
    const activeHit = orderedHits[safeActiveIndex];
    if (!activeHit || !dialogRef.current) return;
    const nodes = dialogRef.current.querySelectorAll<HTMLElement>("[data-hit-id]");
    const el = Array.from(nodes).find((n) => n.dataset.hitId === activeHit.id);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [open, orderedHits, safeActiveIndex]);

  const triggerSelect = (hit: SearchHit) => {
    const trimmed = query.trim();
    onSelect(hit, trimmed);
    onClose();
  };

  const handleDialogKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      if (orderedHits.length > 0) {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % orderedHits.length);
      }
      return;
    }
    if (e.key === "ArrowUp") {
      if (orderedHits.length > 0) {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + orderedHits.length) % orderedHits.length);
      }
      return;
    }
    if (e.key === "Tab" && dialogRef.current) {
      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'input:not([disabled]), button:not([disabled]):not([tabindex="-1"]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length > 0) {
        const idx = focusable.indexOf(document.activeElement as HTMLElement);
        e.preventDefault();
        const nextIdx = e.shiftKey
          ? (idx <= 0 ? focusable.length - 1 : idx - 1)
          : (idx === -1 || idx >= focusable.length - 1 ? 0 : idx + 1);
        focusable[nextIdx]?.focus();
      }
      return;
    }
    if (e.key === "Enter") {
      const target = e.target as HTMLElement | null;
      const isControlButton =
        target instanceof HTMLButtonElement &&
        target.dataset.testid !== "search-hit";
      const isCheckbox = target instanceof HTMLInputElement && target.type === "checkbox";
      if (!isControlButton && !isCheckbox && orderedHits.length > 0) {
        const chosen = orderedHits[safeActiveIndex];
        if (chosen) {
          e.preventDefault();
          triggerSelect(chosen);
        }
      }
    }
  };

  if (!open) return null;

  const trimmedQuery = query.trim();
  let flatCounter = 0;

  return (
    <div
      data-testid="workspace-search-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 px-4 pt-[10vh] backdrop-blur-[2px]"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t("Поиск по рабочему пространству")}
        data-testid="workspace-search-dialog"
        onKeyDown={handleDialogKeyDown}
        className="flex max-h-[75vh] w-full max-w-[940px] flex-col overflow-hidden rounded-2xl border border-border bg-card text-foreground shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => scheduleQuerySearch(e.target.value)}
            placeholder={t("Поиск по чатам, пространствам, тредам и файлам…")}
            aria-label={t("Поисковый запрос")}
            data-testid="workspace-search-input"
            maxLength={200}
            className="min-w-0 flex-1 bg-transparent text-start text-sm outline-none placeholder:text-muted-foreground"
          />
          {query.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                scheduleQuerySearch("");
                inputRef.current?.focus();
              }}
              data-testid="workspace-search-clear"
              aria-label={t("Очистить поиск")}
              title={t("Очистить поиск")}
              className="rounded-full p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
          <kbd className="ms-1 hidden shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-block">
            Esc
          </kbd>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-sidebar/30 px-4 py-2">
          <div role="tablist" aria-label={t("Категории поиска")} data-testid="search-category-tabs" className="flex flex-wrap items-center gap-1">
            {CATEGORY_TABS.map((tab) => {
              const count = categoryCount(totalByCategory, tab.id);
              const selected = category === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`search-tab-${tab.id}`}
                  onClick={() => handleCategoryChange(tab.id)}
                  className={cn(
                    "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors",
                    selected ? "bg-primary text-primary-foreground" : "text-foreground/75 hover:bg-accent hover:text-foreground",
                  )}
                >
                  <span>{t(tab.label)}</span>
                  {count !== null ? (
                    <span
                      data-testid={`search-tab-count-${tab.id}`}
                      className={cn(
                        "rounded-full px-1.5 py-0.2 text-[10px] tabular-nums",
                        selected ? "bg-primary-foreground/20 text-primary-foreground" : "bg-muted text-muted-foreground",
                      )}
                    >
                      {count}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {activeSpaceId ? (
            <label
              className="ms-auto inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
              title={activeSpaceTitle ?? undefined}
            >
              <input
                type="checkbox"
                checked={onlyCurrentSpace}
                onChange={(e) => handleScopeToggle(e.target.checked)}
                data-testid="search-scope-space"
                className="h-3.5 w-3.5 accent-primary"
              />
              <FolderKanban className="h-3.5 w-3.5 shrink-0" />
              <span>{t("Только это пространство")}</span>
            </label>
          ) : null}
        </div>

        {revokedNotice ? (
          <div
            data-testid="search-revoked-notice"
            className="flex items-center gap-2 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-xs text-warning"
          >
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
            <span className="text-start">{revokedNotice}</span>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto p-2" role="listbox" aria-label={t("Результаты поиска")} data-testid="search-results-list">
          {!trimmedQuery ? (
            <div className="px-4 py-10 text-center text-sm text-muted-foreground" data-testid="search-state-empty-query">
              {t("Введите запрос для поиска по чатам, пространствам, тредам и файлам")}
            </div>
          ) : loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground" data-testid="search-state-loading">
              <SpiralMark spin className="h-4 w-4" />
              <span>{t("Поиск…")}</span>
            </div>
          ) : error ? (
            <div className="flex flex-col items-center gap-3 px-4 py-8 text-center" data-testid="search-state-error" data-error-code={error.code}>
              <TriangleAlert className="h-5 w-5 text-danger" />
              <p className="text-sm text-danger">{error.message}</p>
              <Button variant="outline" onClick={handleRetry} data-testid="search-retry" className="h-8 px-3 text-xs">
                <RotateCw className="h-3.5 w-3.5" /> {t("Повторить")}
              </Button>
            </div>
          ) : orderedHits.length === 0 && completedQuery === trimmedQuery ? (
            <div className="px-4 py-10 text-center text-sm text-muted-foreground" data-testid="search-state-no-results">
              {online && !revokedNotice && <Noli pose="search" className="mb-3" />}
              <p className="text-lg font-semibold text-foreground">{t("Ничего не найдено")}</p>
              {online && !revokedNotice && <p className="mt-1">{t("Под клавиатурой тоже проверил. Попробуйте другое слово.")}</p>}
            </div>
          ) : (
            <div className="space-y-3">
              {groups.map((g) => (
                <div key={g.key} data-testid={`search-group-${g.key}`}>
                  {g.label ? (
                    <p className="px-3 py-1 text-start text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                      {t(g.label)}
                    </p>
                  ) : null}
                  <div className="space-y-0.5">
                    {g.items.map((hit) => {
                      const idx = flatCounter++;
                      const isActive = idx === safeActiveIndex;
                      const meta = hitContextMeta(hit);
                      const dateLabel = formatHitDate(hit.updatedAt, locale);
                      return (
                        <button
                          key={hit.id}
                          type="button"
                          role="option"
                          tabIndex={-1}
                          aria-selected={isActive}
                          data-testid="search-hit"
                          data-hit-id={hit.id}
                          data-hit-kind={hit.kind}
                          data-active={String(isActive)}
                          onMouseEnter={() => setActiveIndex(idx)}
                          onClick={() => triggerSelect(hit)}
                          className={cn(
                            "flex w-full items-start gap-3 rounded-xl px-3 py-2.5 text-start transition-colors",
                            isActive ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
                          )}
                        >
                          <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-muted/80">
                            <HitIcon kind={hit.kind} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center gap-2">
                              <span className="min-w-0 flex-1 truncate text-sm font-medium" data-testid="search-hit-title">
                                <HighlightedText text={hit.title} ranges={hit.titleHighlights} />
                              </span>
                              {dateLabel ? (
                                <span className="ms-auto shrink-0 text-[11px] text-muted-foreground">{dateLabel}</span>
                              ) : null}
                            </span>
                            {meta ? (
                              <span
                                dir={hit.kind === "file" ? "ltr" : "auto"}
                                className="mt-0.5 block truncate text-start text-[11px] text-muted-foreground"
                                data-testid="search-hit-meta"
                              >
                                {meta}
                              </span>
                            ) : null}
                            {hit.snippet ? (
                              <span
                                className="mt-1 line-clamp-2 block text-xs leading-relaxed text-foreground/80"
                                data-testid="search-hit-snippet"
                              >
                                <HighlightedText text={hit.snippet} ranges={hit.snippetHighlights} />
                              </span>
                            ) : null}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              {hasMore ? (
                <div className="flex justify-center pt-1 pb-2">
                  <Button
                    variant="outline"
                    disabled={loadingMore}
                    onClick={handleLoadMore}
                    data-testid="search-load-more"
                    className="h-8 px-4 text-xs"
                  >
                    {loadingMore ? <SpiralMark spin className="h-3.5 w-3.5" /> : null}
                    {t("Показать ещё")}
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border bg-sidebar/20 px-4 py-2 text-[11px] text-muted-foreground">
          <span>{t("↑↓ — навигация, Enter — открыть, Esc — закрыть")}</span>
          {orderedHits.length > 0 ? (
            <span className="ms-auto tabular-nums">{t("Показано: {n}", { n: orderedHits.length })}</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
