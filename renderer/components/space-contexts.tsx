"use client";

import { TelegramSources } from "./telegram";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Building2, Camera, Database, FileText, FolderKanban, Globe2, Layers, MessageSquare, Plus, Share2, Table2, Trash2, Unlink } from "lucide-react";
import {
  api,
  type ContextLevel,
  type ContextMember,
  type ContextShareRecord,
  type NamedContextDetail,
  type NamedContextSummary,
  type SpaceFileView,
  type SpaceRole,
  type SpaceSummary,
  type ThreadSummary,
} from "@/lib/api";
import { useT } from "@/lib/i18n";
import { CONTEXTS_CACHE_PREFIX, contextsListKey, DEFAULT_CONTEXTS_LIST_TTL_MS, queryCache } from "@/lib/query-cache";
import { cn, fileName, isTabularPath } from "@/lib/utils";
import { formatSnapshotDayMonth } from "@/components/context-bar";
import {
  ContextMetaBadges,
  formatExpiryDate,
  inferContextLevelFromScope,
  isContextExpired,
} from "@/components/context-meta-badges";
import { FilePreviewPane } from "@/components/markdown-preview";
import { ShareContextDialog } from "@/components/share-context-dialog";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

export interface SpaceContextsPageProps {
  readonly spaceId: string;
  readonly spaceRole: SpaceRole;
  readonly online: boolean;
  readonly threads: readonly ThreadSummary[];
  readonly spaces?: readonly SpaceSummary[];
  readonly selfUserId?: string;
  readonly focusContextId?: string;
  readonly onContextsChanged?: () => void;
}

interface ContextPreviewTarget {
  readonly path: string;
  readonly sourceScope?: string;
  readonly versionId?: string;
  readonly verified?: boolean;
  readonly contextLevel?: ContextLevel;
  readonly departmentName?: string;
  readonly expiresAt?: string;
  readonly expired?: boolean;
}

function isOrgContext(c: Pick<NamedContextSummary, "level" | "scopeId">): boolean {
  return (
    c.level === "department" ||
    c.level === "company" ||
    c.scopeId.startsWith("dept:") ||
    c.scopeId.startsWith("company:")
  );
}

function formatShareTargetLabel(
  share: ContextShareRecord,
  spacesById: ReadonlyMap<string, SpaceSummary>,
  t: ReturnType<typeof useT>,
): string {
  if (share.targetType === "space") {
    const sp = spacesById.get(share.targetId);
    return sp ? t("Пространство «{name}»", { name: sp.title }) : t("Пространство {id}", { id: share.targetId });
  }
  if (share.targetType === "thread") {
    const [sid, tid] = share.targetId.split("/");
    const sp = sid ? spacesById.get(sid) : undefined;
    if (sp && tid) return `${sp.title} / ${tid}`;
    return t("Тред {id}", { id: share.targetId });
  }
  if (share.targetType === "user") return t("Личный чат");
  if (share.targetType === "conversation") return t("Личный диалог");
  return t("Департамент");
}

/**
 * Space «Контексты» tab (`space-context-stage-3`).
 * Lists owned and incoming shared contexts, lets owners/editors create contexts, attach/remove references
 * (without deleting underlying files), share (`live`/`snapshot`), and revoke access.
 * Any file preview strictly opens in the right-side 60% inline `FilePreviewPane` (NO modals per AGENTS.md).
 */
export function SpaceContextsPage({
  spaceId,
  spaceRole,
  online,
  threads,
  spaces,
  selfUserId,
  focusContextId,
  onContextsChanged,
}: SpaceContextsPageProps) {
  const t = useT();
  const canMutate = spaceRole === "owner" || spaceRole === "editor";
  const currentScope = `shared:${spaceId}`;

  const [contexts, setContexts] = useState<NamedContextSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(focusContextId ?? null);
  const [detail, setDetail] = useState<NamedContextDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [spaceFiles, setSpaceFiles] = useState<SpaceFileView[]>([]);
  const [selectedFileToAdd, setSelectedFileToAdd] = useState("");
  const [selectedThreadToAdd, setSelectedThreadToAdd] = useState("");
  const [mutatingMember, setMutatingMember] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [creating, setCreating] = useState(false);

  const [shareOpen, setShareOpen] = useState(false);
  const [revokingShareId, setRevokingShareId] = useState<string | null>(null);

  const [previewTarget, setPreviewTarget] = useState<ContextPreviewTarget | null>(null);

  const spacesById = useMemo(() => new Map((spaces ?? []).map((s) => [s.id, s])), [spaces]);
  const threadsById = useMemo(() => new Map(threads.map((th) => [th.id, th])), [threads]);

  const loadList = useCallback(async () => {
    const a = api();
    const listFn = a?.listContexts;
    if (!listFn) {
      setLoadingList(false);
      return;
    }
    queryCache.syncApiScope(a);
    setLoadingList(true);
    setError(null);
    const applyList = (items: NamedContextSummary[]) => {
      const activeList = items.filter((c) => !c.archivedAt);
      setContexts(activeList);
      setSelectedId((prev) => {
        if (focusContextId && activeList.some((c) => c.id === focusContextId)) return focusContextId;
        if (prev && activeList.some((c) => c.id === prev)) return prev;
        return activeList[0]?.id ?? null;
      });
    };
    try {
      const items = await queryCache.getOrFetch(
        contextsListKey(spaceId, true),
        async () => {
          const res = await listFn({ spaceId, includeShared: true });
          if (!res.ok) throw new Error(res.error.message || t("Не удалось загрузить контексты."));
          return res.value;
        },
        {
          ttlMs: DEFAULT_CONTEXTS_LIST_TTL_MS,
          onRevalidate: applyList,
        },
      );
      applyList(items);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : t("Не удалось загрузить контексты."));
    } finally {
      setLoadingList(false);
    }
  }, [focusContextId, spaceId, t]);

  const loadDetail = useCallback(
    async (contextId: string) => {
      const getFn = api()?.getContext;
      if (!getFn) return;
      setLoadingDetail(true);
      try {
        const res = await getFn({ contextId, spaceId });
        if (res.ok) {
          setDetail(res.value);
        } else {
          setError(res.error.message || t("Не удалось загрузить контекст."));
        }
      } catch {
        setError(t("Не удалось загрузить контекст."));
      } finally {
        setLoadingDetail(false);
      }
    },
    [spaceId, t],
  );

  useEffect(() => {
    setPreviewTarget(null);
    setDetail(null);
    if (online) {
      void loadList();
    } else {
      setLoadingList(false);
    }
  }, [loadList, online, spaceId]);

  useEffect(() => {
    if (focusContextId) setSelectedId(focusContextId);
  }, [focusContextId]);

  useEffect(() => {
    if (!selectedId || !online) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId);
  }, [loadDetail, online, selectedId]);

  useEffect(() => {
    if (!canMutate || !online) return undefined;
    const listFiles = api()?.listSpace;
    if (!listFiles) return undefined;
    let cancelled = false;
    void listFiles(undefined, spaceId).then(
      (r) => {
        if (!cancelled && r?.ok) setSpaceFiles(r.value);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [canMutate, online, spaceId]);

  const ownedContexts = useMemo(
    () => contexts.filter((c) => !isOrgContext(c) && !c.sharedVia && c.scopeId === currentScope),
    [contexts, currentScope],
  );
  const orgContexts = useMemo(
    () => contexts.filter((c) => isOrgContext(c)),
    [contexts],
  );
  const incomingContexts = useMemo(
    () => contexts.filter((c) => !isOrgContext(c) && (Boolean(c.sharedVia) || c.scopeId !== currentScope)),
    [contexts, currentScope],
  );

  const memberFilePaths = useMemo(
    () => new Set((detail?.members ?? []).filter((m) => m.refType === "file").map((m) => m.refId)),
    [detail?.members],
  );
  const memberThreadIds = useMemo(
    () => new Set((detail?.members ?? []).filter((m) => m.refType === "thread").map((m) => m.refId)),
    [detail?.members],
  );

  const addableFiles = useMemo(
    () => spaceFiles.filter((f) => !memberFilePaths.has(f.path)),
    [memberFilePaths, spaceFiles],
  );
  const addableThreads = useMemo(
    () => threads.filter((th) => !memberThreadIds.has(th.id)),
    [memberThreadIds, threads],
  );

  useEffect(() => {
    setSelectedFileToAdd((prev) =>
      prev && addableFiles.some((f) => f.path === prev) ? prev : (addableFiles[0]?.path ?? ""),
    );
  }, [addableFiles]);

  useEffect(() => {
    setSelectedThreadToAdd((prev) =>
      prev && addableThreads.some((th) => th.id === prev) ? prev : (addableThreads[0]?.id ?? ""),
    );
  }, [addableThreads]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!canMutate || !online || creating || !trimmed) return;
    const createFn = api()?.createContext;
    if (!createFn) return;
    setCreating(true);
    setError(null);
    try {
      const res = await createFn({
        spaceId,
        name: trimmed,
        ...(newDesc.trim() ? { description: newDesc.trim() } : {}),
      });
      if (res.ok) {
        queryCache.invalidate(CONTEXTS_CACHE_PREFIX);
        const created = res.value;
        setNewName("");
        setNewDesc("");
        setCreateOpen(false);
        setContexts((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
        setSelectedId(created.id);
        setDetail(created);
        onContextsChanged?.();
      } else {
        setError(res.error.message || t("Не удалось создать контекст."));
      }
    } catch {
      setError(t("Не удалось создать контекст."));
    } finally {
      setCreating(false);
    }
  };

  const handleAddFile = async () => {
    if (!detail || !selectedFileToAdd || mutatingMember || !canMutate || detail.readOnly || isOrgContext(detail)) return;
    const addFn = api()?.addContextMembers;
    if (!addFn) return;
    setMutatingMember(true);
    setError(null);
    try {
      const res = await addFn({
        contextId: detail.id,
        spaceId,
        members: [{ refType: "file", refId: selectedFileToAdd, label: fileName(selectedFileToAdd) }],
      });
      if (res.ok) {
        queryCache.invalidate(CONTEXTS_CACHE_PREFIX);
        const nextMembers = res.value;
        setDetail((prev) => (prev ? { ...prev, members: nextMembers, memberCount: nextMembers.length } : prev));
        setContexts((prev) =>
          prev.map((c) => (c.id === detail.id ? { ...c, memberCount: nextMembers.length } : c)),
        );
        onContextsChanged?.();
      } else {
        setError(res.error.message || t("Не удалось добавить источник."));
      }
    } catch {
      setError(t("Не удалось добавить источник."));
    } finally {
      setMutatingMember(false);
    }
  };

  const handleAddThread = async () => {
    if (!detail || !selectedThreadToAdd || mutatingMember || !canMutate || detail.readOnly || isOrgContext(detail)) return;
    const addFn = api()?.addContextMembers;
    if (!addFn) return;
    const th = threadsById.get(selectedThreadToAdd);
    setMutatingMember(true);
    setError(null);
    try {
      const res = await addFn({
        contextId: detail.id,
        spaceId,
        members: [{ refType: "thread", refId: selectedThreadToAdd, ...(th ? { label: th.title } : {}) }],
      });
      if (res.ok) {
        queryCache.invalidate(CONTEXTS_CACHE_PREFIX);
        const nextMembers = res.value;
        setDetail((prev) => (prev ? { ...prev, members: nextMembers, memberCount: nextMembers.length } : prev));
        setContexts((prev) =>
          prev.map((c) => (c.id === detail.id ? { ...c, memberCount: nextMembers.length } : c)),
        );
        onContextsChanged?.();
      } else {
        setError(res.error.message || t("Не удалось добавить источник."));
      }
    } catch {
      setError(t("Не удалось добавить источник."));
    } finally {
      setMutatingMember(false);
    }
  };

  const handleRemoveMember = async (m: ContextMember) => {
    if (!detail || mutatingMember || !canMutate || detail.readOnly || isOrgContext(detail)) return;
    const removeFn = api()?.removeContextMember;
    if (!removeFn) return;
    setMutatingMember(true);
    setError(null);
    try {
      const res = await removeFn({
        contextId: detail.id,
        spaceId,
        refType: m.refType,
        refScope: m.refScope,
        refId: m.refId,
      });
      if (res.ok) {
        queryCache.invalidate(CONTEXTS_CACHE_PREFIX);
        const nextMembers = res.value;
        setDetail((prev) => (prev ? { ...prev, members: nextMembers, memberCount: nextMembers.length } : prev));
        setContexts((prev) =>
          prev.map((c) => (c.id === detail.id ? { ...c, memberCount: nextMembers.length } : c)),
        );
        onContextsChanged?.();
      } else {
        setError(res.error.message || t("Не удалось убрать источник."));
      }
    } catch {
      setError(t("Не удалось убрать источник."));
    } finally {
      setMutatingMember(false);
    }
  };

  const handleRevokeShare = async (shareId: string) => {
    if (!detail || revokingShareId || !canMutate || detail.readOnly || isOrgContext(detail)) return;
    const revokeFn = api()?.revokeContextShare;
    if (!revokeFn) return;
    setRevokingShareId(shareId);
    setError(null);
    try {
      const res = await revokeFn({ contextId: detail.id, shareId, spaceId });
      if (res.ok) {
        queryCache.invalidate(CONTEXTS_CACHE_PREFIX);
        setDetail((prev) => {
          if (!prev) return prev;
          const nextShares = (prev.shares ?? []).filter((s) => s.id !== shareId);
          return { ...prev, shares: nextShares, shareCount: nextShares.filter((s) => !s.revokedAt).length };
        });
        setContexts((prev) =>
          prev.map((c) => (c.id === detail.id ? { ...c, shareCount: Math.max(0, c.shareCount - 1) } : c)),
        );
        onContextsChanged?.();
      } else {
        setError(res.error.message || t("Не удалось отозвать доступ."));
      }
    } catch {
      setError(t("Не удалось отозвать доступ."));
    } finally {
      setRevokingShareId(null);
    }
  };

  const openMemberFile = (m: ContextMember) => {
    const isCrossScope = m.refScope !== currentScope;
    const resolvedLevel = detail ? inferContextLevelFromScope(m.refScope, detail.level) : undefined;
    const orgLevel = resolvedLevel === "company" || resolvedLevel === "department" ? resolvedLevel : undefined;
    setPreviewTarget({
      path: m.refId,
      ...(isCrossScope ? { sourceScope: m.refScope } : {}),
      ...(m.pinnedVersion ? { versionId: m.pinnedVersion } : {}),
      ...(detail?.verified ? { verified: true } : {}),
      ...(orgLevel ? { contextLevel: orgLevel } : {}),
      ...(orgLevel === "department" && detail?.departmentName?.trim() ? { departmentName: detail.departmentName.trim() } : {}),
      ...(detail?.expiresAt ? { expiresAt: detail.expiresAt } : {}),
      ...(isContextExpired(detail?.expiresAt, detail?.expired) ? { expired: true } : {}),
    });
  };

  const activeShares = (detail?.shares ?? []).filter((s) => !s.revokedAt);
  const detailIsOrg = Boolean(detail && isOrgContext(detail));
  const detailReadOnly = Boolean(detail && (detail.readOnly || detailIsOrg));
  const canEditDetail = Boolean(detail && canMutate && !detailReadOnly && online);

  return (
    <div
      className="preview-split relative flex h-full min-h-0 overflow-clip rtl:flex-row-reverse"
      data-testid="space-contexts"
    >
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-5" data-testid="space-contexts-main">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight">{t("Контексты пространства")}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t("Объединяйте нужные файлы и треды в подборки и делитесь ими с другими чатами и пространствами.")}
            </p>
          </div>
          {canMutate ? (
            <Button
              type="button"
              disabled={!online}
              onClick={() => setCreateOpen((v) => !v)}
              data-atlas="new-context" data-testid="context-create-toggle"
              className="h-8 gap-1.5 px-3 text-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t("Новый контекст")}</span>
            </Button>
          ) : null}
        </div>

        {error ? (
          <p className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-danger" data-testid="contexts-error">
            {error}
          </p>
        ) : null}

        {canMutate && online && <TelegramSources key={spaceId} space={spaceId} />}
        {createOpen && canMutate ? (
          <form
            onSubmit={(e) => void handleCreate(e)}
            data-testid="context-create-form"
            className="mb-5 space-y-3 rounded-2xl border border-border bg-card p-4 text-start"
          >
            <div className="space-y-1">
              <label htmlFor="ctx-create-name" className="block text-xs font-medium text-muted-foreground">
                {t("Название контекста")}
              </label>
              <input
                id="ctx-create-name"
                type="text"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t("Например, Тендер Ромашка")}
                data-testid="context-create-name"
                className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-foreground/40"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="ctx-create-desc" className="block text-xs font-medium text-muted-foreground">
                {t("Описание (необязательно)")}
              </label>
              <input
                id="ctx-create-desc"
                type="text"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                placeholder={t("Кратко о том, какие документы собраны")}
                data-testid="context-create-description"
                className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-foreground/40"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>
                {t("Отмена")}
              </Button>
              <Button type="submit" disabled={creating || !newName.trim()} data-testid="context-create-submit">
                {creating ? <SpiralMark spin className="h-3.5 w-3.5" /> : null}
                <span>{t("Создать")}</span>
              </Button>
            </div>
          </form>
        ) : null}

        {loadingList ? (
          <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
            <SpiralMark spin className="h-4 w-4" />
            <span>{t("Загрузка…")}</span>
          </div>
        ) : (
          <div className="grid gap-5 lg:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]">
            <div className="space-y-5">
              <section data-testid="contexts-owned-list">
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">{t("Свои контексты")}</h3>
                {ownedContexts.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-border px-3 py-3 text-xs text-muted-foreground" data-testid="contexts-owned-empty">
                    {t("В этом пространстве пока нет сохранённых контекстов.")}
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {ownedContexts.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          data-testid="context-list-item"
                          data-context-id={c.id}
                          aria-current={selectedId === c.id ? "true" : undefined}
                          onClick={() => setSelectedId(c.id)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-start text-sm transition-colors",
                            selectedId === c.id
                              ? "border-primary/40 bg-accent text-accent-foreground"
                              : "border-transparent hover:bg-accent/50",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <Layers className="h-3.5 w-3.5 shrink-0 text-brand" />
                            <span className="truncate font-medium">{c.name}</span>
                            <ContextMetaBadges
                              verified={c.verified}
                              expiresAt={c.expiresAt}
                              expired={c.expired}
                              hideLevel
                              compact
                            />
                          </span>
                          <span className="shrink-0 rounded-full bg-background/80 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                            {c.memberCount}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {orgContexts.length > 0 ? (
                <section data-testid="contexts-org-list">
                  <h3 className="mb-2 text-xs font-medium text-muted-foreground">
                    {t("Контексты компании и департаментов")}
                  </h3>
                  <ul className="space-y-1">
                    {orgContexts.map((c) => {
                      const level = inferContextLevelFromScope(c.scopeId, c.level);
                      const isCompany = level === "company";
                      return (
                        <li key={c.id}>
                          <button
                            type="button"
                            data-testid="context-org-item"
                            data-context-id={c.id}
                            data-context-level={level}
                            aria-current={selectedId === c.id ? "true" : undefined}
                            onClick={() => setSelectedId(c.id)}
                            className={cn(
                              "flex w-full flex-col gap-1 rounded-xl border px-3 py-2 text-start text-sm transition-colors",
                              selectedId === c.id
                                ? "border-emerald-500/40 bg-accent text-accent-foreground"
                                : "border-transparent hover:bg-accent/50",
                            )}
                          >
                            <span className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-2">
                                {isCompany ? (
                                  <Globe2 className="h-3.5 w-3.5 shrink-0 text-brand" />
                                ) : (
                                  <Building2 className="h-3.5 w-3.5 shrink-0 text-brand" />
                                )}
                                <span className="truncate font-medium">{c.name}</span>
                              </span>
                              <span className="shrink-0 rounded-full bg-background/80 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                                {c.memberCount}
                              </span>
                            </span>
                            <ContextMetaBadges
                              level={level}
                              scope={c.scopeId}
                              departmentName={c.departmentName}
                              verified={c.verified}
                              expiresAt={c.expiresAt}
                              expired={c.expired}
                              showExpiryDate
                              compact
                            />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ) : null}

              <section data-testid="contexts-shared-list">
                <h3 className="mb-2 text-xs font-medium text-muted-foreground">{t("Доступные из других пространств")}</h3>
                {incomingContexts.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
                    {t("Нет входящих расшаренных контекстов.")}
                  </p>
                ) : (
                  <ul className="space-y-1">
                    {incomingContexts.map((c) => {
                      const isSnap = c.sharedVia?.mode === "snapshot";
                      const dateStr = isSnap ? formatSnapshotDayMonth(c.sharedVia?.snapshotAt) : null;
                      const shareExp = formatExpiryDate(c.sharedVia?.expiresAt);
                      return (
                        <li key={`${c.id}:${c.sharedVia?.shareId ?? "in"}`}>
                          <button
                            type="button"
                            data-testid="context-shared-item"
                            data-context-id={c.id}
                            aria-current={selectedId === c.id ? "true" : undefined}
                            onClick={() => setSelectedId(c.id)}
                            className={cn(
                              "flex w-full flex-col gap-1 rounded-xl border px-3 py-2 text-start text-sm transition-colors",
                              selectedId === c.id
                                ? "border-sky-500/40 bg-accent text-accent-foreground"
                                : "border-transparent hover:bg-accent/50",
                            )}
                          >
                            <span className="flex items-center justify-between gap-2">
                              <span className="flex min-w-0 items-center gap-2">
                                {isSnap ? (
                                  <Camera className="h-3.5 w-3.5 shrink-0 text-info" />
                                ) : (
                                  <Layers className="h-3.5 w-3.5 shrink-0 text-brand" />
                                )}
                                <span className="truncate font-medium">{c.name}</span>
                              </span>
                              <span className="shrink-0 rounded-full bg-background/80 px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                                {c.memberCount}
                              </span>
                            </span>
                            <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <span>
                                {isSnap
                                  ? dateStr
                                    ? t("Снимок от {date}", { date: dateStr })
                                    : t("Снимок")
                                  : t("Живая ссылка")}
                              </span>
                              {shareExp ? <span>· {t("до {date}", { date: shareExp })}</span> : null}
                              <ContextMetaBadges
                                verified={c.verified}
                                expiresAt={c.expiresAt}
                                expired={c.expired}
                                hideLevel
                                compact
                              />
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>

            <div className="min-w-0">
              {!selectedId ? (
                <div className="rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                  {t("Выберите контекст слева или создайте новый.")}
                </div>
              ) : loadingDetail || !detail ? (
                <div className="flex items-center gap-2 rounded-2xl border border-border bg-card p-6 text-sm text-muted-foreground">
                  <SpiralMark spin className="h-4 w-4" />
                  <span>{t("Загрузка…")}</span>
                </div>
              ) : (
                <div className="space-y-5 rounded-2xl border border-border bg-card p-5 text-start" data-testid="context-detail">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-base font-semibold tracking-tight" data-testid="context-detail-name">
                          {detail.name}
                        </h3>
                        <ContextMetaBadges
                          level={detail.level}
                          scope={detail.scopeId}
                          departmentName={detail.departmentName}
                          verified={detail.verified}
                          expiresAt={detail.expiresAt}
                          expired={detail.expired}
                          showExpiryDate
                        />
                        {detail.sharedVia ? (
                          <span className="rounded-full bg-sky-500/10 px-2 py-0.5 text-[11px] text-info">
                            {detail.sharedVia.mode === "snapshot"
                              ? formatSnapshotDayMonth(detail.sharedVia.snapshotAt)
                                ? t("Снимок от {date}", { date: formatSnapshotDayMonth(detail.sharedVia.snapshotAt)! })
                                : t("Снимок")
                              : t("Живая ссылка")}
                            {formatExpiryDate(detail.sharedVia.expiresAt)
                              ? ` · ${t("до {date}", { date: formatExpiryDate(detail.sharedVia.expiresAt)! })}`
                              : ""}
                          </span>
                        ) : null}
                        {detailReadOnly || !canMutate ? (
                          <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] text-muted-foreground">
                            {t("Только чтение")}
                          </span>
                        ) : null}
                      </div>
                      {detail.description ? (
                        <p className="mt-1 text-xs text-muted-foreground">{detail.description}</p>
                      ) : null}
                    </div>
                    {canEditDetail ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setShareOpen(true)}
                        data-testid="context-share-btn"
                        className="h-8 gap-1.5 px-3 text-xs"
                      >
                        <Share2 className="h-3.5 w-3.5" />
                        <span>{t("Поделиться…")}</span>
                      </Button>
                    ) : null}
                  </div>

                  {/* Members */}
                  <section className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-medium text-muted-foreground">
                        {t("Источники ({count})", { count: detail.members.length })}
                      </h4>
                    </div>

                    {canEditDetail ? (
                      <div className="flex flex-wrap gap-2" data-testid="context-add-member-controls">
                        {addableFiles.length > 0 ? (
                          <div className="flex min-w-52 flex-1 items-center gap-1.5">
                            <select
                              value={selectedFileToAdd}
                              onChange={(e) => setSelectedFileToAdd(e.target.value)}
                              data-testid="context-add-file-select"
                              aria-label={t("Добавить файл")}
                              className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-xs outline-none"
                            >
                              {addableFiles.map((f) => (
                                <option key={f.path} value={f.path}>
                                  {f.path}
                                </option>
                              ))}
                            </select>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={mutatingMember || !selectedFileToAdd}
                              onClick={() => void handleAddFile()}
                              data-testid="context-add-file-submit"
                              className="h-8 shrink-0 px-2.5 text-xs"
                            >
                              {t("+ Файл")}
                            </Button>
                          </div>
                        ) : null}
                        {addableThreads.length > 0 ? (
                          <div className="flex min-w-44 flex-1 items-center gap-1.5">
                            <select
                              value={selectedThreadToAdd}
                              onChange={(e) => setSelectedThreadToAdd(e.target.value)}
                              data-testid="context-add-thread-select"
                              aria-label={t("Добавить тред")}
                              className="h-8 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 text-xs outline-none"
                            >
                              {addableThreads.map((th) => (
                                <option key={th.id} value={th.id}>
                                  {th.title}
                                </option>
                              ))}
                            </select>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={mutatingMember || !selectedThreadToAdd}
                              onClick={() => void handleAddThread()}
                              data-testid="context-add-thread-submit"
                              className="h-8 shrink-0 px-2.5 text-xs"
                            >
                              {t("+ Тред")}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {detail.members.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-border px-3 py-3 text-xs text-muted-foreground" data-testid="context-members-empty">
                        {t("Добавьте файлы или треды пространства в этот контекст.")}
                      </p>
                    ) : (
                      <ul className="divide-y divide-border rounded-xl border border-border" data-testid="context-members-list">
                        {detail.members.map((m) => {
                          const key = `${m.refType}:${m.refScope}:${m.refId}`;
                          const isFile = m.refType === "file";
                          const threadTitle = m.refType === "thread" ? threadsById.get(m.refId)?.title : undefined;
                          const label =
                            m.label || (isFile ? fileName(m.refId) : threadTitle || m.refId);
                          return (
                            <li
                              key={key}
                              data-testid="context-member-item"
                              data-ref-type={m.refType}
                              data-ref-id={m.refId}
                              className="flex items-center justify-between gap-2 px-3 py-2"
                            >
                              {isFile ? (
                                <button
                                  type="button"
                                  data-testid="context-member-open-file"
                                  data-file-path={m.refId}
                                  onClick={() => openMemberFile(m)}
                                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-start transition-colors hover:text-brand"
                                >
                                  {isTabularPath(m.refId) ? (
                                    <Table2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                                  ) : (
                                    <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                                  )}
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-medium">{label}</span>
                                    <span className="block truncate text-[11px] text-muted-foreground">{m.refId}</span>
                                  </span>
                                </button>
                              ) : (
                                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                                  {m.refType === "thread" ? (
                                    <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" />
                                  ) : m.refType === "prefix" ? (
                                    <FolderKanban className="h-4 w-4 shrink-0 text-muted-foreground" />
                                  ) : m.refType === "connection" ? (
                                    <Database className="h-4 w-4 shrink-0 text-muted-foreground" />
                                  ) : m.refType === "dataset" ? (
                                    <Table2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                                  ) : (
                                    <Layers className="h-4 w-4 shrink-0 text-muted-foreground" />
                                  )}
                                  <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
                                </div>
                              )}
                              {canEditDetail ? (
                                <button
                                  type="button"
                                  disabled={mutatingMember}
                                  onClick={() => void handleRemoveMember(m)}
                                  data-testid="context-member-remove"
                                  title={t("Убрать из контекста")}
                                  aria-label={t("Убрать из контекста")}
                                  className="shrink-0 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-red-500/15 hover:text-danger disabled:opacity-40"
                                >
                                  <Unlink className="h-3.5 w-3.5" />
                                </button>
                              ) : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>

                  {/* Active shares (visible only to context owners/editors, never leaked to external recipients or org contexts) */}
                  {!detailReadOnly && detail.shares !== undefined ? (
                    <section className="space-y-2 border-t border-border pt-4" data-testid="context-shares-section">
                      <h4 className="text-xs font-medium text-muted-foreground">
                        {t("Открыт доступ ({count})", { count: activeShares.length })}
                      </h4>
                      {activeShares.length === 0 ? (
                        <p className="text-xs text-muted-foreground" data-testid="context-shares-empty">
                          {t("Этот контекст пока никому не передан.")}
                        </p>
                      ) : (
                        <ul className="divide-y divide-border rounded-xl border border-border" data-testid="context-shares-list">
                          {activeShares.map((s) => {
                            const isSnap = s.mode === "snapshot";
                            const dateStr = isSnap ? formatSnapshotDayMonth(s.snapshotAt) : null;
                            const shareExpiry = formatExpiryDate(s.expiresAt);
                            const shareExpired = isContextExpired(s.expiresAt);
                            return (
                              <li
                                key={s.id}
                                data-testid="context-share-item"
                                data-share-id={s.id}
                                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                              >
                                <div className="min-w-0 flex-1">
                                  <p className="truncate font-medium text-foreground">
                                    {formatShareTargetLabel(s, spacesById, t)}
                                  </p>
                                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                                    {isSnap
                                      ? dateStr
                                        ? t("Снимок от {date}", { date: dateStr })
                                        : t("Снимок")
                                      : t("Живая ссылка")}
                                    {shareExpiry
                                      ? ` · ${shareExpired ? t("Истёк {date}", { date: shareExpiry }) : t("до {date}", { date: shareExpiry })}`
                                      : ""}
                                  </p>
                                </div>
                                {canEditDetail ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    disabled={revokingShareId === s.id}
                                    onClick={() => void handleRevokeShare(s.id)}
                                    data-testid="context-share-revoke"
                                    className="h-7 gap-1 px-2.5 text-[11px] text-danger hover:bg-red-500/10"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    <span>{t("Отозвать доступ")}</span>
                                  </Button>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>
                  ) : null}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {previewTarget ? (
        <FilePreviewPane
          path={previewTarget.path}
          spaceId={spaceId}
          sourceScope={previewTarget.sourceScope}
          versionId={previewTarget.versionId}
          canEdit={canMutate && !previewTarget.sourceScope && !previewTarget.versionId}
          verified={previewTarget.verified}
          contextLevel={previewTarget.contextLevel}
          departmentName={previewTarget.departmentName}
          expiresAt={previewTarget.expiresAt}
          expired={previewTarget.expired}
          onClose={() => setPreviewTarget(null)}
          onOpenExternal={() => void api()?.openSpaceFile(previewTarget.path, spaceId)}
          onSave={() => void api()?.saveSpaceFile(previewTarget.path, spaceId)}
        />
      ) : null}

      <ShareContextDialog
        open={shareOpen}
        mode="share-out"
        context={detail}
        spaces={spaces}
        selfUserId={selfUserId}
        onClose={() => setShareOpen(false)}
        onShared={(share) => {
          setDetail((prev) =>
            prev
              ? {
                  ...prev,
                  shares: [...(prev.shares ?? []), share],
                  shareCount: (prev.shareCount ?? 0) + 1,
                }
              : prev,
          );
          setContexts((prev) =>
            prev.map((c) => (detail && c.id === detail.id ? { ...c, shareCount: c.shareCount + 1 } : c)),
          );
          onContextsChanged?.();
        }}
      />
    </div>
  );
}
