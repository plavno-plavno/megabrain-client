"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Camera, Layers, Share2, X } from "lucide-react";
import {
  api,
  type ContextShareMode,
  type ContextShareRecord,
  type ContextShareTargetType,
  type NamedContextSummary,
  type SpaceSummary,
  type ThreadSummary,
} from "@/lib/api";
import { useT } from "@/lib/i18n";
import {
  CONTEXTS_CACHE_PREFIX,
  contextsListKey,
  DEFAULT_CONCURRENCY_LIMIT,
  DEFAULT_CONTEXTS_LIST_TTL_MS,
  DEFAULT_SPACES_LIST_TTL_MS,
  mapWithConcurrency,
  queryCache,
  SPACES_LIST_KEY,
} from "@/lib/query-cache";
import { cn } from "@/lib/utils";
import { usePagePreviewOcclude } from "@/components/page-preview-occlusion";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

export interface ShareContextDialogProps {
  readonly open: boolean;
  readonly mode: "share-out" | "attach-here";
  /** Context being shared in `share-out` mode. */
  readonly context?: Pick<NamedContextSummary, "id" | "name" | "spaceId" | "scopeId"> | null;
  /** Fixed target in `attach-here` mode (current Space thread or personal chat). */
  readonly attachTarget?: {
    readonly targetType: "space" | "thread" | "conversation" | "user";
    readonly targetId: string;
    readonly label: string;
    readonly currentSpaceId?: string;
  };
  /** Optional preloaded spaces to avoid an extra round-trip. */
  readonly spaces?: readonly SpaceSummary[];
  /** Current user's ID for sharing into personal chat (`targetType: "user"`). */
  readonly selfUserId?: string;
  readonly onClose: () => void;
  readonly onShared?: (share: ContextShareRecord) => void;
}

type ShareOutTargetKind = "space" | "thread" | "user";
type ExpirationOption = "none" | "7" | "30" | "90";

function computeExpiresAt(opt: ExpirationOption): string | undefined {
  if (opt === "none") return undefined;
  const days = Number(opt);
  if (!Number.isFinite(days) || days <= 0) return undefined;
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

/**
 * Action dialog for sharing a named context (`live` or `snapshot`) into another Space, thread, or personal chat,
 * or attaching an existing named context into the current chat/thread.
 * Always calls `usePagePreviewOcclude(open)` so active native HTML `WebContentsView` previews stay occluded.
 */
export function ShareContextDialog({
  open,
  mode,
  context,
  attachTarget,
  spaces: initialSpaces,
  selfUserId,
  onClose,
  onShared,
}: ShareContextDialogProps) {
  const t = useT();
  usePagePreviewOcclude(open);

  const [shareMode, setShareMode] = useState<ContextShareMode>("live");
  const [expiration, setExpiration] = useState<ExpirationOption>("none");
  const [targetKind, setTargetKind] = useState<ShareOutTargetKind>("space");
  const [spaces, setSpaces] = useState<readonly SpaceSummary[]>(initialSpaces ?? []);
  const [selectedSpaceId, setSelectedSpaceId] = useState<string>("");
  const [threads, setThreads] = useState<readonly ThreadSummary[]>([]);
  const [selectedThreadId, setSelectedThreadId] = useState<string>("");
  const [loadingThreads, setLoadingThreads] = useState(false);

  const [availableContexts, setAvailableContexts] = useState<readonly NamedContextSummary[]>([]);
  const [selectedContextId, setSelectedContextId] = useState<string>("");
  const [loadingList, setLoadingList] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Escape to close while open.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, open]);

  // Reset transient state each time dialog opens.
  useEffect(() => {
    if (!open) return;
    setError(null);
    setSubmitting(false);
    setShareMode("live");
    setExpiration("none");
    setTargetKind("space");
    setThreads([]);
    setSelectedThreadId("");
  }, [open, mode, context?.id]);

  // Load Spaces for `share-out` and for discovering shareable contexts in `attach-here`.
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    const a = api();
    queryCache.syncApiScope(a);
    const loadSpaces = async (): Promise<readonly SpaceSummary[]> => {
      if (initialSpaces && initialSpaces.length > 0) {
        setSpaces(initialSpaces);
        return initialSpaces;
      }
      if (!a?.listSpaces) {
        setSpaces([]);
        return [];
      }
      const list = await queryCache
        .getOrFetch(
          SPACES_LIST_KEY,
          async () => {
            const res = await a.listSpaces();
            if (!res.ok) throw new Error(res.error.code);
            return res.value;
          },
          {
            ttlMs: DEFAULT_SPACES_LIST_TTL_MS,
            onRevalidate: (fresh) => {
              if (!cancelled) setSpaces(fresh);
            },
          },
        )
        .catch(() => [] as SpaceSummary[]);
      if (cancelled) return [];
      setSpaces(list);
      return list;
    };

    setLoadingList(true);
    void loadSpaces()
      .then(async (loadedSpaces) => {
        if (cancelled) return;
        if (mode === "share-out") {
          const candidates = loadedSpaces.filter((sp) => sp.id !== context?.spaceId);
          const preferred = candidates[0]?.id ?? loadedSpaces[0]?.id ?? "";
          setSelectedSpaceId(preferred);
          return;
        }
        // `attach-here`: collect own named contexts from personal space and writable Spaces with bounded concurrency & SWR/TTL cache.
        if (!a?.listContexts) {
          setAvailableContexts([]);
          setSelectedContextId("");
          return;
        }
        const writableSpaceIds = new Set<string>();
        for (const sp of loadedSpaces) {
          if (sp.role === "owner" || sp.role === "editor") writableSpaceIds.add(sp.id);
        }
        if (attachTarget?.currentSpaceId) writableSpaceIds.add(attachTarget.currentSpaceId);
        const targets: Array<{ readonly spaceId?: string }> = [{}, ...Array.from(writableSpaceIds, (sid) => ({ spaceId: sid }))];

        const results = await mapWithConcurrency(targets, DEFAULT_CONCURRENCY_LIMIT, (target) =>
          queryCache
            .getOrFetch(
              contextsListKey(target.spaceId, false),
              async () => {
                const res = await a.listContexts(
                  target.spaceId ? { spaceId: target.spaceId, includeShared: false } : { includeShared: false },
                );
                if (!res.ok) throw new Error(res.error.code);
                return res.value;
              },
              { ttlMs: DEFAULT_CONTEXTS_LIST_TTL_MS },
            )
            .catch(() => [] as NamedContextSummary[]),
        );
        if (cancelled) return;
        const byId = new Map<string, NamedContextSummary>();
        for (const list of results) {
          for (const item of list) {
            const isOrg =
              item.level === "department" ||
              item.level === "company" ||
              item.scopeId.startsWith("dept:") ||
              item.scopeId.startsWith("company:");
            if (!item.archivedAt && !isOrg && !byId.has(item.id)) byId.set(item.id, item);
          }
        }
        const merged = [...byId.values()];
        setAvailableContexts(merged);
        setSelectedContextId(merged[0]?.id ?? "");
      })
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });

    return () => {
      cancelled = true;
    };
  }, [attachTarget?.currentSpaceId, context?.spaceId, initialSpaces, mode, open]);

  // Load threads when sharing directly to a thread of the chosen Space.
  useEffect(() => {
    if (!open || mode !== "share-out" || targetKind !== "thread" || !selectedSpaceId) {
      setThreads([]);
      setSelectedThreadId("");
      return undefined;
    }
    let cancelled = false;
    setLoadingThreads(true);
    void api()
      ?.listThreads?.(selectedSpaceId)
      .then((res) => {
        if (cancelled) return;
        const list = res?.ok ? res.value : [];
        setThreads(list);
        setSelectedThreadId(list[0]?.id ?? "");
      })
      .finally(() => {
        if (!cancelled) setLoadingThreads(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, open, selectedSpaceId, targetKind]);

  const selectedAttachContext = useMemo(
    () => availableContexts.find((c) => c.id === selectedContextId) ?? null,
    [availableContexts, selectedContextId],
  );

  const spaceNameById = useMemo(() => new Map(spaces.map((sp) => [sp.id, sp.title])), [spaces]);

  if (!open) return null;

  const canSubmit =
    !submitting &&
    (mode === "share-out"
      ? Boolean(
          context?.id &&
            (targetKind === "user" ||
              (targetKind === "space" && selectedSpaceId) ||
              (targetKind === "thread" && selectedSpaceId && selectedThreadId)),
        )
      : Boolean(attachTarget && selectedAttachContext));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const shareFn = api()?.shareContext;
    if (!shareFn) {
      setError(t("Не удалось поделиться контекстом."));
      return;
    }

    let contextId: string;
    let spaceId: string | undefined;
    let targetType: ContextShareTargetType;
    let targetId: string;

    if (mode === "share-out" && context) {
      contextId = context.id;
      spaceId = context.spaceId;
      if (targetKind === "space") {
        targetType = "space";
        targetId = selectedSpaceId;
      } else if (targetKind === "thread") {
        targetType = "thread";
        targetId = `${selectedSpaceId}/${selectedThreadId}`;
      } else {
        targetType = "user";
        targetId = selfUserId || "self";
      }
    } else if (mode === "attach-here" && attachTarget && selectedAttachContext) {
      contextId = selectedAttachContext.id;
      spaceId = selectedAttachContext.spaceId;
      targetType = attachTarget.targetType;
      targetId = attachTarget.targetId;
    } else {
      return;
    }

    const expiresAt = computeExpiresAt(expiration);
    setSubmitting(true);
    setError(null);
    try {
      const res = await shareFn({
        contextId,
        ...(spaceId ? { spaceId } : {}),
        mode: shareMode,
        targetType,
        targetId,
        ...(expiresAt ? { expiresAt } : {}),
      });
      if (res.ok) {
        queryCache.invalidate(CONTEXTS_CACHE_PREFIX);
        onShared?.(res.value);
        onClose();
      } else {
        setError(
          res.error.code === "forbidden"
            ? t("Недостаточно прав для передачи этого контекста в выбранное назначение.")
            : res.error.message || t("Не удалось поделиться контекстом."),
        );
      }
    } catch {
      setError(t("Не удалось поделиться контекстом."));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={mode === "share-out" ? t("Поделиться контекстом") : t("Подключить контекст")}
      data-page-preview-occlude="true"
      data-testid="share-context-dialog"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-border bg-card text-start shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <Share2 className="h-4 w-4 shrink-0 text-brand" />
              <span className="truncate">
                {mode === "share-out" ? t("Поделиться контекстом") : t("Подключить контекст")}
              </span>
            </h2>
            {mode === "share-out" && context ? (
              <p className="mt-0.5 truncate text-xs text-muted-foreground">{context.name}</p>
            ) : mode === "attach-here" && attachTarget ? (
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {t("Назначение: {target}", { target: attachTarget.label })}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            data-testid="share-context-close"
            aria-label={t("Закрыть")}
            className="rounded-full p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {mode === "share-out" ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-muted-foreground">{t("Куда открыть доступ")}</span>
                <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label={t("Куда открыть доступ")}>
                  {(
                    [
                      ["space", t("Пространство")],
                      ["thread", t("Тред")],
                      ["user", t("Личный чат")],
                    ] as const
                  ).map(([kind, label]) => (
                    <button
                      key={kind}
                      type="button"
                      role="radio"
                      aria-checked={targetKind === kind}
                      data-testid={`share-target-kind-${kind}`}
                      onClick={() => setTargetKind(kind)}
                      className={cn(
                        "rounded-xl border px-3 py-2 text-xs font-medium transition-colors",
                        targetKind === kind
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {targetKind === "space" || targetKind === "thread" ? (
                <div className="space-y-1.5">
                  <label htmlFor="share-target-space" className="block text-xs font-medium text-muted-foreground">
                    {t("Целевое пространство")}
                  </label>
                  {loadingList ? (
                    <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                      <SpiralMark spin className="h-3.5 w-3.5" />
                      <span>{t("Загрузка…")}</span>
                    </div>
                  ) : spaces.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t("Нет доступных пространств.")}</p>
                  ) : (
                    <select
                      id="share-target-space"
                      value={selectedSpaceId}
                      onChange={(e) => setSelectedSpaceId(e.target.value)}
                      data-testid="share-target-space"
                      className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-foreground/40"
                    >
                      {spaces.map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.title}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              ) : null}

              {targetKind === "thread" ? (
                <div className="space-y-1.5">
                  <label htmlFor="share-target-thread" className="block text-xs font-medium text-muted-foreground">
                    {t("Целевой тред")}
                  </label>
                  {loadingThreads ? (
                    <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                      <SpiralMark spin className="h-3.5 w-3.5" />
                      <span>{t("Загрузка…")}</span>
                    </div>
                  ) : threads.length === 0 ? (
                    <p className="text-xs text-muted-foreground">{t("В выбранном пространстве нет тредов.")}</p>
                  ) : (
                    <select
                      id="share-target-thread"
                      value={selectedThreadId}
                      onChange={(e) => setSelectedThreadId(e.target.value)}
                      data-testid="share-target-thread"
                      className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-foreground/40"
                    >
                      {threads.map((th) => (
                        <option key={th.id} value={th.id}>
                          {th.title}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              ) : null}

              {targetKind === "user" ? (
                <p className="rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  {t("Контекст станет доступен только в ваших личных чатах и не будет виден другим участникам.")}
                </p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="attach-context-select" className="block text-xs font-medium text-muted-foreground">
                {t("Выберите контекст")}
              </label>
              {loadingList ? (
                <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                  <SpiralMark spin className="h-3.5 w-3.5" />
                  <span>{t("Загрузка…")}</span>
                </div>
              ) : availableContexts.length === 0 ? (
                <p className="rounded-xl border border-border bg-muted/40 px-3 py-2.5 text-xs text-muted-foreground" data-testid="attach-context-empty">
                  {t("Нет сохранённых контекстов. Создайте контекст во вкладке «Контексты».")}
                </p>
              ) : (
                <select
                  id="attach-context-select"
                  value={selectedContextId}
                  onChange={(e) => setSelectedContextId(e.target.value)}
                  data-testid="attach-context-select"
                  className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-foreground/40"
                >
                  {availableContexts.map((c) => {
                    const origin = c.spaceId ? (spaceNameById.get(c.spaceId) ?? c.spaceId) : t("Личное");
                    return (
                      <option key={c.id} value={c.id}>
                        {`${c.name} (${origin})`}
                      </option>
                    );
                  })}
                </select>
              )}
            </div>
          )}

          <div className="space-y-2">
            <span className="block text-xs font-medium text-muted-foreground">{t("Режим доступа")}</span>
            <div className="grid gap-2" role="radiogroup" aria-label={t("Режим доступа")}>
              <button
                type="button"
                role="radio"
                aria-checked={shareMode === "live"}
                data-testid="share-mode-live"
                onClick={() => setShareMode("live")}
                className={cn(
                  "flex items-start gap-3 rounded-xl border p-3 text-start transition-colors",
                  shareMode === "live"
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-background hover:bg-accent/50",
                )}
              >
                <Layers className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{t("Живая ссылка")}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {t("Новые и обновлённые файлы контекста будут появляться в целевом чате автоматически")}
                  </span>
                </span>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={shareMode === "snapshot"}
                data-testid="share-mode-snapshot"
                onClick={() => setShareMode("snapshot")}
                className={cn(
                  "flex items-start gap-3 rounded-xl border p-3 text-start transition-colors",
                  shareMode === "snapshot"
                    ? "border-primary bg-primary/10 text-foreground"
                    : "border-border bg-background hover:bg-accent/50",
                )}
              >
                <Camera className="mt-0.5 h-4 w-4 shrink-0 text-info" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">{t("Снимок")}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {t("Зафиксировать текущий состав и версии файлов на момент передачи — дальнейшие правки не затронут копию")}
                  </span>
                </span>
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="share-expiration" className="block text-xs font-medium text-muted-foreground">
              {t("Срок действия")}
            </label>
            <select
              id="share-expiration"
              value={expiration}
              onChange={(e) => setExpiration(e.target.value as ExpirationOption)}
              data-testid="share-expiration"
              className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-foreground/40"
            >
              <option value="none">{t("Без ограничения по времени")}</option>
              <option value="7">{t("На 7 дней")}</option>
              <option value="30">{t("На 30 дней")}</option>
              <option value="90">{t("На 90 дней")}</option>
            </select>
          </div>

          {error ? (
            <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-danger" data-testid="share-context-error">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose} disabled={submitting} data-testid="share-context-cancel">
            {t("Отмена")}
          </Button>
          <Button type="submit" disabled={!canSubmit} data-testid="share-context-submit">
            {submitting ? <SpiralMark spin className="h-3.5 w-3.5" /> : null}
            <span>{mode === "share-out" ? t("Поделиться") : t("Подключить")}</span>
          </Button>
        </div>
      </form>
    </div>
  );
}
