"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Camera,
  FileText,
  FolderKanban,
  Globe2,
  Layers,
  MessageSquare,
  Plus,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  api,
  type ActiveContextChip,
  type ActiveContextsResponse,
  type ContextLevel,
  type ContextSensitivity,
  type NamedContextDetail,
  type SpaceSummary,
} from "@/lib/api";
import { useT } from "@/lib/i18n";
import { activeContextsKey, CONTEXTS_CACHE_PREFIX, DEFAULT_ACTIVE_CONTEXTS_TTL_MS, queryCache } from "@/lib/query-cache";
import { cn, fileName } from "@/lib/utils";
import {
  ContextMetaBadges,
  inferContextLevelFromScope,
  isContextExpired,
} from "@/components/context-meta-badges";
import { ShareContextDialog } from "@/components/share-context-dialog";
import { SpiralMark } from "@/components/ui/spring-logo";

export interface ContextBarFilePreviewRequest {
  readonly path: string;
  readonly spaceId?: string;
  readonly sourceScope?: string;
  readonly versionId?: string;
  readonly verified?: boolean;
  readonly contextLevel?: ContextLevel;
  readonly departmentName?: string;
  readonly expiresAt?: string;
  readonly expired?: boolean;
  readonly sensitivity?: ContextSensitivity;
}

export interface ContextBarProps {
  /** Present in Space threads; omitted in personal chat (`Dialog`). */
  readonly spaceId?: string;
  readonly spaceTitle?: string;
  readonly threadId?: string;
  readonly threadTitle?: string;
  readonly conversationId?: string;
  readonly selfUserId?: string;
  readonly online: boolean;
  /** Whether the user can attach a named context here (`true` in personal chat, `owner`/`editor` in Space). */
  readonly canAttach?: boolean;
  readonly spaces?: readonly SpaceSummary[];
  /** Increment to force a reload after external mutations (e.g. share or revoke in the Contexts tab). */
  readonly refreshNonce?: number;
  /** Opens a file from a named or organizational context directly in the right-side 60% `FilePreviewPane`. */
  readonly onOpenFile?: (req: ContextBarFilePreviewRequest) => void;
  /** Navigates to the Space «Контексты» tab (optionally focusing a specific context). */
  readonly onOpenContextsTab?: (contextId?: string) => void;
  readonly onAttached?: () => void;
}

/** Formats an ISO timestamp as `DD.MM` in UTC so snapshot badges stay compact and timezone-stable. */
export function formatSnapshotDayMonth(iso: string | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}.${mm}`;
}

function isOrgChip(chip: ActiveContextChip): boolean {
  return chip.kind === "department" || chip.kind === "company";
}

/**
 * Compact single-line context indicator above the composer in personal chats and Space threads.
 * Shows active hierarchy layers (adaptively hiding empty Department/Company levels), interactive Department/Company
 * chips with «Проверено» / expiry badges, attached named contexts (`live` vs `snapshot`), inline source inspection,
 * and a `[+]` button to attach a named context.
 * Zero ML jargon, zero inline `style="..."`, graceful offline degradation.
 */
export function ContextBar({
  spaceId,
  spaceTitle,
  threadId,
  threadTitle,
  conversationId,
  selfUserId,
  online,
  canAttach = false,
  spaces,
  refreshNonce = 0,
  onOpenFile,
  onOpenContextsTab,
  onAttached,
}: ContextBarProps) {
  const t = useT();
  const [active, setActive] = useState<ActiveContextsResponse | null>(null);
  const [localReload, setLocalReload] = useState(0);
  const [attachOpen, setAttachOpen] = useState(false);

  const [inspectedChip, setInspectedChip] = useState<ActiveContextChip | null>(null);
  const [inspectedDetail, setInspectedDetail] = useState<NamedContextDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  useEffect(() => {
    setInspectedChip(null);
    setInspectedDetail(null);
  }, [spaceId, threadId, conversationId]);

  useEffect(() => {
    if (!online) return undefined;
    const a = api();
    const fetchActive = a?.getActiveContexts;
    if (!fetchActive) return undefined;
    queryCache.syncApiScope(a);
    let cancelled = false;
    const key = activeContextsKey({ spaceId, threadId, conversationId });
    if (refreshNonce > 0 || localReload > 0) {
      queryCache.invalidate(key);
    }
    void queryCache
      .getOrFetch(
        key,
        async () => {
          const res = await fetchActive({
            ...(spaceId ? { spaceId } : {}),
            ...(threadId ? { threadId } : {}),
            ...(conversationId ? { conversationId } : {}),
          });
          if (!res.ok) throw new Error(res.error.code);
          return res.value;
        },
        {
          ttlMs: DEFAULT_ACTIVE_CONTEXTS_TTL_MS,
          onRevalidate: (fresh) => {
            if (!cancelled) setActive(fresh);
          },
        },
      )
      .then(
        (value) => {
          if (!cancelled) setActive(value);
        },
        () => {
          // Graceful offline/error degradation: keep base chips visible without blocking chat input.
        },
      );
    return () => {
      cancelled = true;
    };
  }, [conversationId, localReload, online, refreshNonce, spaceId, threadId]);

  const inspectChip = useCallback(
    (chip: ActiveContextChip) => {
      if (inspectedChip?.id === chip.id && inspectedChip?.shareId === chip.shareId) {
        setInspectedChip(null);
        setInspectedDetail(null);
        return;
      }
      setInspectedChip(chip);
      setInspectedDetail(null);
      const contextId = chip.contextId ?? chip.id;
      const getCtx = api()?.getContext;
      if (!online || !getCtx) return;
      setLoadingDetail(true);
      void getCtx({
        contextId,
        ...(spaceId ? { spaceId } : {}),
        ...(threadId ? { threadId } : {}),
        ...(conversationId ? { conversationId } : {}),
      })
        .then((res) => {
          if (res?.ok) setInspectedDetail(res.value);
        })
        .catch(() => undefined)
        .finally(() => setLoadingDetail(false));
    },
    [conversationId, inspectedChip?.id, inspectedChip?.shareId, online, spaceId, threadId],
  );

  const serverItems = useMemo(() => active?.items ?? [], [active]);
  const namedChips = useMemo(() => serverItems.filter((c) => c.kind === "named"), [serverItems]);
  const departmentChips = useMemo(() => serverItems.filter((c) => c.kind === "department"), [serverItems]);
  const companyChips = useMemo(() => serverItems.filter((c) => c.kind === "company"), [serverItems]);

  const showDepartmentFallback = Boolean(active?.hasDepartmentContext && departmentChips.length === 0);
  const showCompanyFallback = Boolean(active?.hasCompanyContext && companyChips.length === 0);

  const resolvedSpaceLabel = spaceTitle || serverItems.find((c) => c.kind === "space")?.label || spaceId || "";

  const attachTarget = useMemo(() => {
    if (spaceId && threadId) {
      return {
        targetType: "thread" as const,
        targetId: `${spaceId}/${threadId}`,
        label: threadTitle ? `${resolvedSpaceLabel} / ${threadTitle}` : resolvedSpaceLabel,
        currentSpaceId: spaceId,
      };
    }
    if (spaceId) {
      return {
        targetType: "space" as const,
        targetId: spaceId,
        label: resolvedSpaceLabel,
        currentSpaceId: spaceId,
      };
    }
    if (conversationId) {
      return {
        targetType: "conversation" as const,
        targetId: conversationId,
        label: t("Этот чат"),
      };
    }
    return {
      targetType: "user" as const,
      targetId: selfUserId || "self",
      label: t("Этот чат"),
    };
  }, [conversationId, resolvedSpaceLabel, selfUserId, spaceId, t, threadId, threadTitle]);

  const renderOrgChip = (chip: ActiveContextChip, kind: "department" | "company") => {
    const label =
      kind === "department"
        ? (chip.departmentName?.trim() || chip.label || t("Департамент"))
        : (chip.label || t("Компания"));
    const expired = isContextExpired(chip.expiresAt, chip.expired);
    const verified = Boolean(chip.verified) && !expired;
    const selected = inspectedChip?.id === chip.id && inspectedChip?.shareId === chip.shareId;
    const testId = kind === "department" ? "context-chip-department" : "context-chip-company";
    const Icon = kind === "department" ? Building2 : Globe2;

    const inner = (
      <>
        <Icon className="h-3 w-3 shrink-0 text-muted-foreground" />
        <span className="truncate">{label}</span>
        {verified ? (
          <span
            data-testid="context-verified-badge"
            title={t("Проверенный источник")}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-medium text-success"
          >
            <ShieldCheck className="h-2.5 w-2.5 shrink-0" />
            <span>{t("Проверено")}</span>
          </span>
        ) : null}
        {expired ? (
          <span
            data-testid="context-expired-badge"
            title={t("Срок актуальности истёк")}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.2 text-[10px] font-medium text-warning"
          >
            <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
            <span>{t("Устарело")}</span>
          </span>
        ) : null}
      </>
    );

    if (chip.contextId) {
      return (
        <button
          key={`${kind}:${chip.id}`}
          type="button"
          data-testid={testId}
          data-chip-kind={kind}
          data-context-id={chip.contextId}
          data-verified={verified ? "true" : undefined}
          data-expired={expired ? "true" : undefined}
          title={label}
          onClick={() => inspectChip(chip)}
          className={cn(
            "inline-flex max-w-64 cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-start transition-colors",
            expired
              ? "border-amber-500/40 bg-amber-500/10 text-foreground/80 hover:bg-amber-500/15"
              : verified
                ? "border-emerald-500/35 bg-emerald-500/5 text-foreground hover:bg-emerald-500/15"
                : "border-border bg-secondary/70 text-foreground/85 hover:bg-accent",
            selected && "ring-1 ring-foreground/40",
          )}
        >
          {inner}
        </button>
      );
    }

    return (
      <span
        key={`${kind}:${chip.id}`}
        data-testid={testId}
        data-chip-kind={kind}
        data-verified={verified ? "true" : undefined}
        data-expired={expired ? "true" : undefined}
        title={label}
        className={cn(
          "inline-flex max-w-64 items-center gap-1 rounded-full border px-2 py-0.5",
          expired
            ? "border-amber-500/40 bg-amber-500/10 text-foreground/80"
            : verified
              ? "border-emerald-500/35 bg-emerald-500/5 text-foreground"
              : "border-border bg-secondary/70 text-foreground/85",
        )}
      >
        {inner}
      </span>
    );
  };

  const inspectedIsOrg = Boolean(inspectedChip && isOrgChip(inspectedChip));
  const inspectedLevel: ContextLevel | undefined = inspectedChip
    ? inferContextLevelFromScope(
        inspectedDetail?.scopeId ?? inspectedChip.sourceScope,
        inspectedDetail?.level ??
          inspectedChip.level ??
          (inspectedChip.kind === "company"
            ? "company"
            : inspectedChip.kind === "department"
              ? "department"
              : undefined),
      )
    : undefined;
  const inspectedDepartmentName =
    inspectedDetail?.departmentName?.trim() ||
    inspectedChip?.departmentName?.trim() ||
    (inspectedChip?.kind === "department" ? inspectedChip.label : undefined);
  const inspectedVerified = inspectedDetail?.verified ?? inspectedChip?.verified;
  const inspectedExpiresAt = inspectedDetail?.expiresAt ?? inspectedChip?.expiresAt;
  const inspectedExpired = isContextExpired(
    inspectedExpiresAt,
    inspectedDetail?.expired ?? inspectedChip?.expired,
  );
  const inspectedSensitivity = inspectedDetail?.sensitivity ?? inspectedChip?.sensitivity;

  return (
    <div className="mb-2" data-testid="context-bar">
      {inspectedChip ? (
        <div
          data-testid="context-chip-sources"
          className="mb-1.5 rounded-xl border border-border bg-card/95 px-3 py-2 text-start text-xs shadow-sm"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 font-medium text-foreground">
              {inspectedChip.kind === "company" ? (
                <Globe2 className="h-3.5 w-3.5 shrink-0 text-brand" />
              ) : inspectedChip.kind === "department" ? (
                <Building2 className="h-3.5 w-3.5 shrink-0 text-brand" />
              ) : inspectedChip.mode === "snapshot" ? (
                <Camera className="h-3.5 w-3.5 shrink-0 text-info" />
              ) : (
                <Layers className="h-3.5 w-3.5 shrink-0 text-brand" />
              )}
              <span className="truncate">
                {inspectedChip.kind === "department"
                  ? (inspectedChip.departmentName?.trim() || inspectedChip.label)
                  : inspectedChip.label}
              </span>
              {inspectedIsOrg ? (
                <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                  {t("Только чтение")}
                </span>
              ) : (
                <span className="shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                  {inspectedChip.mode === "snapshot" ? t("Снимок") : t("Живая ссылка")}
                </span>
              )}
              <ContextMetaBadges
                level={inspectedLevel}
                scope={inspectedDetail?.scopeId ?? inspectedChip.sourceScope}
                departmentName={inspectedDepartmentName}
                verified={inspectedVerified}
                expiresAt={inspectedExpiresAt}
                expired={inspectedExpired}
                showExpiryDate
                hideLevel={!inspectedIsOrg}
                compact
              />
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {onOpenContextsTab ? (
                <button
                  type="button"
                  data-testid="context-chip-open-tab"
                  onClick={() => onOpenContextsTab(inspectedChip.contextId ?? inspectedChip.id)}
                  className="rounded-md px-2 py-0.5 text-[11px] text-info hover:bg-accent"
                >
                  {t("Контексты")}
                </button>
              ) : null}
              <button
                type="button"
                aria-label={t("Закрыть")}
                onClick={() => {
                  setInspectedChip(null);
                  setInspectedDetail(null);
                }}
                className="rounded-md p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {loadingDetail ? (
            <div className="mt-2 flex items-center gap-1.5 text-muted-foreground">
              <SpiralMark spin className="h-3 w-3" />
              <span>{t("Загрузка…")}</span>
            </div>
          ) : inspectedDetail && inspectedDetail.members.length > 0 ? (
            <ul className="mt-2 space-y-1">
              {inspectedDetail.members.map((m) => {
                const key = `${m.refType}:${m.refScope}:${m.refId}`;
                const display = m.label || (m.refType === "file" ? fileName(m.refId) : m.refId);
                if (m.refType === "file" && onOpenFile) {
                  const fileLevel = inferContextLevelFromScope(m.refScope, inspectedLevel);
                  const orgLevel =
                    fileLevel === "company" || fileLevel === "department" ? fileLevel : undefined;
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        data-testid="context-bar-source-file"
                        data-file-path={m.refId}
                        onClick={() =>
                          onOpenFile({
                            path: m.refId,
                            ...(spaceId ? { spaceId } : {}),
                            sourceScope: m.refScope,
                            ...(m.pinnedVersion ? { versionId: m.pinnedVersion } : {}),
                            ...(inspectedVerified ? { verified: true } : {}),
                            ...(orgLevel ? { contextLevel: orgLevel } : {}),
                            ...(orgLevel === "department" && inspectedDepartmentName
                              ? { departmentName: inspectedDepartmentName }
                              : {}),
                            ...(inspectedExpiresAt ? { expiresAt: inspectedExpiresAt } : {}),
                            ...(inspectedExpired ? { expired: true } : {}),
                            ...(inspectedSensitivity ? { sensitivity: inspectedSensitivity } : {}),
                          })
                        }
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-start text-foreground/85 transition-colors hover:bg-accent hover:text-foreground"
                      >
                        <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{display}</span>
                      </button>
                    </li>
                  );
                }
                return (
                  <li key={key} className="flex items-center gap-2 px-2 py-1 text-muted-foreground">
                    {m.refType === "thread" ? (
                      <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                    ) : (
                      <Layers className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{display}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-1.5 text-muted-foreground">{t("Источники этого контекста не указаны.")}</p>
          )}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className="font-medium text-foreground/75">{t("Контекст:")}</span>

        {spaceId ? (
          <>
            {threadId ? (
              <span
                data-testid="context-chip"
                data-chip-kind="thread"
                className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-foreground/85"
              >
                <MessageSquare className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span>{t("Тред")}</span>
              </span>
            ) : null}
            <span
              data-testid="context-chip"
              data-chip-kind="space"
              className="inline-flex max-w-44 items-center gap-1 rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-foreground/85"
              title={resolvedSpaceLabel}
            >
              <FolderKanban className="h-3 w-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{resolvedSpaceLabel}</span>
            </span>
          </>
        ) : (
          <>
            <span
              data-testid="context-chip"
              data-chip-kind="personal"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-foreground/85"
            >
              <MessageSquare className="h-3 w-3 shrink-0 text-muted-foreground" />
              <span>{t("Этот чат")}</span>
            </span>
            <span
              data-testid="context-chip"
              data-chip-kind="personal-files"
              className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-foreground/85"
            >
              <FolderKanban className="h-3 w-3 shrink-0 text-muted-foreground" />
              <span>{t("Мои файлы")}</span>
            </span>
          </>
        )}

        {departmentChips.map((chip) => renderOrgChip(chip, "department"))}
        {showDepartmentFallback ? (
          <span
            data-testid="context-chip-department"
            data-chip-kind="department"
            className="inline-flex max-w-40 items-center gap-1 rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-foreground/85"
          >
            <Building2 className="h-3 w-3 shrink-0 text-muted-foreground" />
            <span className="truncate">{t("Департамент")}</span>
          </span>
        ) : null}

        {companyChips.map((chip) => renderOrgChip(chip, "company"))}
        {showCompanyFallback ? (
          <span
            data-testid="context-chip-company"
            data-chip-kind="company"
            className="inline-flex max-w-40 items-center gap-1 rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-foreground/85"
          >
            <Globe2 className="h-3 w-3 shrink-0 text-muted-foreground" />
            <span className="truncate">{t("Компания")}</span>
          </span>
        ) : null}

        {namedChips.map((chip) => {
          const isSnapshot = chip.mode === "snapshot";
          const shortDate = isSnapshot ? formatSnapshotDayMonth(chip.snapshotAt) : null;
          const label = isSnapshot
            ? shortDate
              ? t("{name} · снимок от {date}", { name: chip.label, date: shortDate })
              : t("{name} · снимок", { name: chip.label })
            : chip.label;
          const tooltip = isSnapshot
            ? t("Снимок — зафиксированные версии файлов на момент передачи")
            : t("Живая ссылка — обновления подтягиваются автоматически");
          const expired = isContextExpired(chip.expiresAt, chip.expired);
          const verified = Boolean(chip.verified) && !expired;
          const selected = inspectedChip?.id === chip.id && inspectedChip?.shareId === chip.shareId;
          return (
            <button
              key={`${chip.id}:${chip.shareId ?? "own"}`}
              type="button"
              data-testid="context-chip-named"
              data-context-id={chip.contextId ?? chip.id}
              data-share-mode={chip.mode ?? "live"}
              data-verified={verified ? "true" : undefined}
              data-expired={expired ? "true" : undefined}
              title={tooltip}
              onClick={() => inspectChip(chip)}
              className={cn(
                "inline-flex max-w-72 items-center gap-1 rounded-full border px-2 py-0.5 text-start transition-colors",
                expired
                  ? "border-amber-500/40 bg-amber-500/10 text-foreground/80 hover:bg-amber-500/15"
                  : isSnapshot
                    ? "border-sky-500/35 bg-sky-500/10 text-info hover:bg-sky-500/20"
                    : "border-brand/35 bg-brand/10 text-foreground hover:bg-brand/20",
                selected && "ring-1 ring-foreground/40",
              )}
            >
              {isSnapshot ? (
                <Camera className="h-3 w-3 shrink-0" />
              ) : (
                <Layers className="h-3 w-3 shrink-0 text-brand" />
              )}
              <span className="truncate">{label}</span>
              {verified ? (
                <span
                  data-testid="context-verified-badge"
                  title={t("Проверенный источник")}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-medium text-success"
                >
                  <ShieldCheck className="h-2.5 w-2.5 shrink-0" />
                  <span>{t("Проверено")}</span>
                </span>
              ) : null}
              {expired ? (
                <span
                  data-testid="context-expired-badge"
                  title={t("Срок актуальности истёк")}
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.2 text-[10px] font-medium text-warning"
                >
                  <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
                  <span>{t("Устарело")}</span>
                </span>
              ) : null}
            </button>
          );
        })}

        {canAttach ? (
          <button
            type="button"
            disabled={!online}
            data-atlas="attach-context" data-testid="context-bar-add"
            title={t("Подключить контекст")}
            aria-label={t("Подключить контекст")}
            onClick={() => setAttachOpen(true)}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground transition-colors hover:border-foreground/50 hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>

      <ShareContextDialog
        open={attachOpen}
        mode="attach-here"
        attachTarget={attachTarget}
        spaces={spaces}
        selfUserId={selfUserId}
        onClose={() => setAttachOpen(false)}
        onShared={() => {
          queryCache.invalidate(CONTEXTS_CACHE_PREFIX);
          setLocalReload((n) => n + 1);
          onAttached?.();
        }}
      />
    </div>
  );
}
