"use client";

import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Code2,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  RefreshCw,
  Save,
  ShieldCheck,
  Wand2,
  X,
} from "lucide-react";
import {
  PAGE_EDITABLE_MAX_BYTES,
  PAGE_STATUS_LABELS,
  type ArtifactPageMeta,
  type ArtifactPageStatus,
  type PagePreviewState,
  type PageVerificationReport,
} from "../../src/shared/page-agent";
import type { SpaceFilePreview } from "../../src/shared/space-files";
import { api, type SpaceFileView } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { PageBuildPane, type PageBuildPaneProps } from "@/components/page-build-pane";
import { Markdown } from "@/lib/markdown";
import { findQueryRanges, HighlightedText } from "@/lib/search-highlight";
import { cn, fileName, isDocxPath, isHtmlPath, isTextPreviewablePath } from "@/lib/utils";
import { CodeEditor, languageForPath } from "@/components/code-editor";
import { usePagePreviewOccluded } from "@/components/page-preview-occlusion";
import { PageReportView } from "@/components/page-report-view";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

const LazyDocxEditorPane = lazy(() => import("@/components/docx-editor").then((m) => ({ default: m.DocxEditorPane })));

export { isDocxPath, isHtmlPath, isTextPreviewablePath };

/** Whether the file can be displayed in rendered Markdown mode. */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

function previewErrorMessage(code: string, t: ReturnType<typeof useT>): string {
  if (code === "too_large") return t("Файл слишком большой для предпросмотра.");
  if (code === "unsupported") return t("Этот тип файла нельзя просмотреть.");
  return t("Не удалось загрузить файл.");
}

function htmlPreviewErrorMessage(code: string, t: ReturnType<typeof useT>): string {
  if (code === "too_large") return t("HTML-файл превышает ограничение 10 МБ для встроенного предпросмотра.");
  if (code === "integrity_mismatch") return t("Контрольная сумма SHA-256 HTML-файла не совпадает с метаданными артефакта.");
  if (code === "unsupported") return t("Этот тип файла нельзя просмотреть.");
  return t("Не удалось открыть предпросмотр страницы.");
}

function htmlStatusTone(status: ArtifactPageStatus): string {
  switch (status) {
    case "passed":
      return "border-emerald-500/30 bg-emerald-500/10 text-success";
    case "passed_with_warnings":
      return "border-amber-500/30 bg-amber-500/10 text-warning";
    case "best_effort":
      return "border-orange-500/30 bg-orange-500/10 text-caution";
  }
}

type PreviewState =
  | { status: "loading" }
  | { status: "ready"; text: string }
  | { status: "readonly"; preview: SpaceFilePreview }
  | { status: "error"; code: string };
type HtmlLoadState =
  | { status: "loading" }
  | { status: "ready"; previewId: string; electronVersion: string; bytes: number }
  | { status: "error"; code: string };
type HtmlSourceState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; text: string; bytes: number; editable: boolean }
  | { status: "error"; code: string };

/**
 * Inline 60% right-hand pane for viewing/editing text files and live isolated HTML pages (split view, no modals).
 */
export function FilePreviewPane(props: PageBuildPaneProps | Parameters<typeof StoredFilePreviewPane>[0]) {
  if ("progress" in props) return <PageBuildPane {...props} />;
  return <StoredFilePreviewPane {...props} />;
}

function StoredFilePreviewPane({
  path,
  spaceId,
  canEdit = true,
  page,
  reportPath,
  highlightQuery,
  onClose,
  onOpenExternal,
  onSave,
  onSaved,
  onPathChange,
  onReviseWithAgent,
}: {
  path: string;
  spaceId?: string;
  canEdit?: boolean;
  page?: ArtifactPageMeta;
  reportPath?: string;
  highlightQuery?: string;
  onClose: () => void;
  onOpenExternal?: () => void;
  onSave?: () => void;
  onSaved?: (file: SpaceFileView) => void;
  onPathChange?: (nextPath: string) => void;
  onReviseWithAgent?: (docPath: string) => void;
}) {
  if (isHtmlPath(path)) {
    return (
      <HtmlFilePreviewPane
        path={path}
        spaceId={spaceId}
        canEdit={canEdit}
        page={page}
        reportPath={reportPath}
        onClose={onClose}
        onSave={onSave}
        onSaved={onSaved}
      />
    );
  }
  if (isDocxPath(path)) {
    return (
      <Suspense
        fallback={
          <aside
            aria-label={fileName(path)}
            data-testid="file-preview-pane"
            data-docx-editor="true"
            className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col items-center justify-center border-s border-border bg-card"
          >
            <SpiralMark spin className="h-5 w-5" />
          </aside>
        }
      >
        <LazyDocxEditorPane
          path={path}
          spaceId={spaceId}
          canEdit={canEdit}
          highlightQuery={highlightQuery}
          onClose={onClose}
          onSave={onSave}
          onSaved={onSaved}
          onPathChange={onPathChange}
          onReviseWithAgent={onReviseWithAgent}
        />
      </Suspense>
    );
  }
  return (
    <FileContentPane
      key={path}
      path={path}
      spaceId={spaceId}
      canEdit={canEdit && isTextPreviewablePath(path)}
      highlightQuery={highlightQuery}
      onClose={onClose}
      onOpenExternal={onOpenExternal}
      onSave={onSave}
      onSaved={onSaved}
    />
  );
}

function HtmlFilePreviewPane({
  path,
  spaceId,
  canEdit,
  page,
  reportPath,
  onClose,
  onSave,
  onSaved,
}: {
  path: string;
  spaceId?: string;
  canEdit: boolean;
  page?: ArtifactPageMeta;
  reportPath?: string;
  onClose: () => void;
  onSave?: () => void;
  onSaved?: (file: SpaceFileView) => void;
}) {
  const t = useT();
  const occluded = usePagePreviewOccluded();
  const resolvedReportPath = page?.reportPath ?? reportPath;
  const hasAgentMetadata = Boolean(page || resolvedReportPath);

  const [htmlMode, setHtmlMode] = useState<"preview" | "source" | "report">("preview");
  const [loadState, setLoadState] = useState<HtmlLoadState>({ status: "loading" });
  const [runtimeState, setRuntimeState] = useState<PagePreviewState>("loading");
  const [reloadNonce, setReloadNonce] = useState(0);

  const [sourceState, setSourceState] = useState<HtmlSourceState>({ status: "idle" });
  const [sourceDraft, setSourceDraft] = useState("");
  const [savingSource, setSavingSource] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const needsPreviewReloadRef = useRef(false);

  const [report, setReport] = useState<PageVerificationReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);
  const [reportNonce, setReportNonce] = useState(0);

  const [browserConfirmOpen, setBrowserConfirmOpen] = useState(false);
  const [openingBrowser, setOpeningBrowser] = useState(false);
  const [browserError, setBrowserError] = useState<string | null>(null);

  const viewportRef = useRef<HTMLDivElement>(null);
  const activePreviewIdRef = useRef<string | null>(null);
  const sourceKey = `${spaceId ?? ""}:${path}`;
  const sourceLoadedKeyRef = useRef<string | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Reset UI mode & local drafts when target changes.
  useEffect(() => {
    sourceLoadedKeyRef.current = null;
    setHtmlMode("preview");
    setSourceState({ status: "idle" });
    setSourceDraft("");
    setSavingSource(false);
    setSaveStatus("idle");
    setSaveError(null);
    setBrowserConfirmOpen(false);
    setBrowserError(null);
    needsPreviewReloadRef.current = false;
  }, [path, spaceId, page?.sha256, resolvedReportPath]);

  // Open and dispose isolated main-process WebContentsView.
  useEffect(() => {
    let cancelled = false;
    let openedId: string | null = null;
    activePreviewIdRef.current = null;
    setLoadState({ status: "loading" });
    setRuntimeState("loading");

    const openFn = api()?.openPagePreview;
    if (!openFn) {
      setLoadState({ status: "error", code: "unavailable" });
      return undefined;
    }

    void openFn({
      path,
      ...(spaceId ? { spaceId } : {}),
      ...(page?.sha256 ? { expectedSha256: page.sha256 } : {}),
      ...(resolvedReportPath ? { reportPath: resolvedReportPath } : {}),
    }).then(
      (res) => {
        if (cancelled) {
          if (res.ok) void api()?.closePagePreview?.(res.value.previewId);
          return;
        }
        if (res.ok) {
          openedId = res.value.previewId;
          activePreviewIdRef.current = res.value.previewId;
          setLoadState({
            status: "ready",
            previewId: res.value.previewId,
            electronVersion: res.value.electronVersion,
            bytes: res.value.bytes,
          });
        } else {
          setLoadState({ status: "error", code: res.error.code });
        }
      },
      () => {
        if (!cancelled) setLoadState({ status: "error", code: "failed" });
      },
    );

    return () => {
      cancelled = true;
      activePreviewIdRef.current = null;
      if (openedId) void api()?.closePagePreview?.(openedId);
    };
  }, [path, spaceId, page?.sha256, resolvedReportPath, reloadNonce]);

  // Listen to main-process preview lifecycle & unconsumed Escape events.
  useEffect(() => {
    const off = api()?.onEvent?.((e) => {
      const id = activePreviewIdRef.current;
      if (!id) return;
      if (e.kind === "pagePreview.state" && e.previewId === id) {
        setRuntimeState(e.state);
      } else if (e.kind === "pagePreview.escape" && e.previewId === id) {
        onCloseRef.current();
      }
    });
    return off;
  }, []);

  // Main renderer Escape closes the pane when focus is outside the native preview and no app modal is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || occluded) return;
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [occluded]);

  // Load verification report when a reportPath is present.
  useEffect(() => {
    if (!resolvedReportPath) {
      setReport(null);
      setReportLoading(false);
      setReportError(null);
      return;
    }
    const readReport = api()?.readPageReport;
    if (!readReport) {
      setReport(null);
      setReportLoading(false);
      setReportError(t("Отчёт проверки недоступен или повреждён."));
      return;
    }
    let cancelled = false;
    setReportLoading(true);
    setReportError(null);
    void readReport(resolvedReportPath, spaceId).then(
      (res) => {
        if (cancelled) return;
        setReportLoading(false);
        if (res.ok) {
          setReport(res.value);
          setReportError(null);
        } else {
          setReport(null);
          setReportError(t("Отчёт проверки недоступен или повреждён."));
        }
      },
      () => {
        if (!cancelled) {
          setReportLoading(false);
          setReport(null);
          setReportError(t("Отчёт проверки недоступен или повреждён."));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [resolvedReportPath, spaceId, reportNonce, t]);

  // Lazy-load HTML source when switching to "source" mode.
  useEffect(() => {
    if (htmlMode !== "source") return;
    if (sourceLoadedKeyRef.current === sourceKey) return;
    let cancelled = false;
    setSourceState({ status: "loading" });
    const req = api()?.readPageSource?.(path, spaceId);
    if (!req) {
      const fallback = api()?.readSpaceText?.(path, spaceId);
      if (!fallback) {
        setSourceState({ status: "error", code: "unavailable" });
        return;
      }
      void fallback.then(
        (r) => {
          if (cancelled) return;
          if (r.ok) {
            sourceLoadedKeyRef.current = sourceKey;
            setSourceState({ status: "ready", text: r.value, bytes: r.value.length, editable: r.value.length <= PAGE_EDITABLE_MAX_BYTES });
            setSourceDraft(r.value);
          } else {
            setSourceState({ status: "error", code: r.error.code });
          }
        },
        () => {
          if (!cancelled) setSourceState({ status: "error", code: "failed" });
        },
      );
      return () => {
        cancelled = true;
      };
    }

    void req.then(
      (r) => {
        if (cancelled) return;
        if (r.ok) {
          sourceLoadedKeyRef.current = sourceKey;
          setSourceState({ status: "ready", text: r.value.text, bytes: r.value.bytes, editable: r.value.editable });
          setSourceDraft(r.value.text);
        } else {
          setSourceState({ status: "error", code: r.error.code });
        }
      },
      () => {
        if (!cancelled) setSourceState({ status: "error", code: "failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [htmlMode, path, sourceKey, spaceId]);

  const previewId = loadState.status === "ready" ? loadState.previewId : null;
  const isCrashedOrHung = runtimeState === "hung" || runtimeState === "crashed";
  const shouldShowNative = Boolean(previewId) && htmlMode === "preview" && !occluded && !isCrashedOrHung;

  // Synchronize native WebContentsView visibility with active mode, recovery overlay, and DOM modals.
  useEffect(() => {
    if (!previewId) return;
    void api()?.setPagePreviewVisible?.({ previewId, visible: shouldShowNative });
  }, [previewId, shouldShowNative]);

  // Synchronize native WebContentsView DIP bounds with the viewport container via rAF-coalesced ResizeObserver.
  const effectiveStatus = page?.status ?? report?.status;
  const expectedElectron = page?.electron ?? report?.build?.electron ?? report?.electron;
  const actualElectron = loadState.status === "ready" ? loadState.electronVersion : undefined;
  const hasElectronMismatch = Boolean(expectedElectron && actualElectron && expectedElectron !== actualElectron);

  useEffect(() => {
    if (!previewId || !shouldShowNative) return;
    const host = viewportRef.current;
    if (!host) return;
    let frameId: number | null = null;

    const sendBounds = () => {
      frameId = null;
      const el = viewportRef.current;
      if (!el || activePreviewIdRef.current !== previewId) return;
      const r = el.getBoundingClientRect();
      void api()?.setPagePreviewBounds?.({
        previewId,
        bounds: {
          x: Math.max(0, r.left),
          y: Math.max(0, r.top),
          width: Math.max(0, r.width),
          height: Math.max(0, r.height),
        },
      });
    };

    const schedule = () => {
      if (frameId !== null) return;
      if (typeof requestAnimationFrame === "function") {
        frameId = requestAnimationFrame(sendBounds);
      } else {
        sendBounds();
      }
    };

    sendBounds();
    window.addEventListener("resize", schedule);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(schedule);
      ro.observe(host);
      if (document.documentElement) ro.observe(document.documentElement);
    }

    return () => {
      window.removeEventListener("resize", schedule);
      ro?.disconnect();
      if (frameId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frameId);
    };
  }, [previewId, shouldShowNative, hasElectronMismatch, browserConfirmOpen, browserError]);

  const canEditHtmlSource = !hasAgentMetadata && canEdit && sourceState.status === "ready" && sourceState.editable;
  const sourceDirty = sourceState.status === "ready" && sourceDraft !== sourceState.text;

  const handleSaveHtmlSource = useCallback(async () => {
    if (!canEditHtmlSource || savingSource || !sourceDirty || sourceState.status !== "ready") return;
    const write = api()?.writeSpaceText;
    if (!write) return;
    setSavingSource(true);
    setSaveStatus("idle");
    setSaveError(null);
    try {
      const r = await write(path, sourceDraft, spaceId);
      if (r.ok) {
        setSourceState({ status: "ready", text: sourceDraft, bytes: sourceDraft.length, editable: sourceState.editable });
        setSaveStatus("saved");
        needsPreviewReloadRef.current = true;
        onSaved?.(r.value);
      } else {
        setSaveStatus("error");
        setSaveError(r.error.code === "forbidden" ? t("Только просмотр: нет прав на изменение файла.") : t("Не удалось сохранить изменения."));
      }
    } catch {
      setSaveStatus("error");
      setSaveError(t("Не удалось сохранить изменения."));
    } finally {
      setSavingSource(false);
    }
  }, [canEditHtmlSource, onSaved, path, savingSource, sourceDirty, sourceDraft, sourceState, spaceId, t]);

  const switchMode = (next: "preview" | "source" | "report") => {
    if (next === "preview" && needsPreviewReloadRef.current) {
      needsPreviewReloadRef.current = false;
      setReloadNonce((n) => n + 1);
    }
    setHtmlMode(next);
  };

  const handleReloadPreview = () => {
    if (!previewId) {
      setReloadNonce((n) => n + 1);
      return;
    }
    setRuntimeState("loading");
    void api()?.reloadPagePreview?.(previewId);
  };

  const handleConfirmBrowserOpen = async () => {
    const openInBrowser = api()?.openPageInBrowser;
    if (!openInBrowser || openingBrowser) return;
    setOpeningBrowser(true);
    setBrowserError(null);
    try {
      const res = await openInBrowser({ path, ...(spaceId ? { spaceId } : {}), confirmed: true });
      if (res.ok) {
        setBrowserConfirmOpen(false);
      } else {
        setBrowserError(t("Не удалось открыть страницу в системном браузере."));
      }
    } catch {
      setBrowserError(t("Не удалось открыть страницу в системном браузере."));
    } finally {
      setOpeningBrowser(false);
    }
  };

  const handleSaveAs = () => {
    if (onSave) {
      onSave();
      return;
    }
    void api()?.saveSpaceFile?.(path, spaceId);
  };

  return (
    <aside
      aria-label={fileName(path)}
      data-testid="file-preview-pane"
      data-preview-kind="html"
      className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-l border-border bg-card"
    >
      {/* Header */}
      <div className="flex max-h-[45%] shrink-0 flex-wrap items-center justify-between gap-2 overflow-y-auto border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-sm font-semibold tracking-tight" data-testid="md-preview-title">
              {fileName(path)}
            </h2>
            <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 font-mono text-[11px] text-muted-foreground" data-testid="editor-language">
              HTML
            </span>
            {effectiveStatus ? (
              <span
                data-testid="html-status-badge"
                data-status={effectiveStatus}
                className={cn("inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium", htmlStatusTone(effectiveStatus))}
              >
                <ShieldCheck className="h-3 w-3" />
                {t(PAGE_STATUS_LABELS[effectiveStatus])}
              </span>
            ) : null}
            {!hasAgentMetadata && !canEdit ? (
              <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground" data-testid="editor-readonly-badge">
                {t("Только чтение")}
              </span>
            ) : null}
          </div>
          <p className="truncate text-xs text-muted-foreground" title={path} data-testid="md-preview-path">
            {path}
          </p>
        </div>

        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
          <div className="flex max-w-full flex-wrap items-center rounded-2xl border border-border bg-background p-0.5" data-testid="html-mode-switcher">
            <button
              type="button"
              onClick={() => switchMode("preview")}
              data-testid="html-mode-preview"
              aria-pressed={htmlMode === "preview"}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs transition-colors",
                htmlMode === "preview" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Eye className="h-3 w-3" /> {t("Просмотр")}
            </button>
            <button
              type="button"
              onClick={() => switchMode("source")}
              data-testid="html-mode-source"
              aria-pressed={htmlMode === "source"}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs transition-colors",
                htmlMode === "source" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Code2 className="h-3 w-3" /> {t("Код")}
            </button>
            {hasAgentMetadata ? (
              <button
                type="button"
                onClick={() => switchMode("report")}
                data-testid="html-mode-report"
                aria-pressed={htmlMode === "report"}
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs transition-colors",
                  htmlMode === "report" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <FileCheck2 className="h-3 w-3" /> {t("Отчёт проверки")}
              </button>
            ) : null}
          </div>

          {htmlMode === "source" && canEditHtmlSource ? (
            <Button
              onClick={() => void handleSaveHtmlSource()}
              disabled={!sourceDirty || savingSource}
              data-testid="editor-save-space"
              className="h-8 px-2.5 text-xs"
            >
              <Save className="h-3.5 w-3.5" /> {savingSource ? t("Сохранение…") : t("Сохранить в пространство")}
            </Button>
          ) : null}

          <Button
            variant="outline"
            onClick={() => {
              setBrowserError(null);
              setBrowserConfirmOpen((v) => !v);
            }}
            data-testid="html-preview-open-browser"
            className="h-8 px-2.5 text-xs"
          >
            <ExternalLink className="h-3.5 w-3.5" /> {t("Открыть в браузере")}
          </Button>
          <Button variant="outline" onClick={handleSaveAs} data-testid="html-preview-save" className="h-8 px-2.5 text-xs">
            <Download className="h-3.5 w-3.5" /> {t("Сохранить как…")}
          </Button>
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

      {/* Non-blocking Electron version mismatch banner */}
      {hasElectronMismatch ? (
        <div
          data-testid="html-electron-mismatch-banner"
          className="flex items-center gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-xs text-warning"
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          <span>
            {t("Страница проверена в Electron {expected}, текущая версия — {actual}. Отображение может незначительно отличаться.", {
              expected: expectedElectron!,
              actual: actualElectron!,
            })}
          </span>
        </div>
      ) : null}

      {/* Inline confirmation bar for opening in the system browser (no modal/dialog) */}
      {browserConfirmOpen ? (
        <div
          data-testid="html-browser-confirm"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2 text-xs text-warning"
        >
          <span className="min-w-0 flex-1">
            {t("Страница откроется в системном браузере вне изолированной песочницы без блокировки сети. Продолжить?")}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              onClick={() => void handleConfirmBrowserOpen()}
              disabled={openingBrowser}
              data-testid="html-browser-confirm-yes"
              className="h-7 px-2.5 text-xs"
            >
              {t("Открыть")}
            </Button>
            <Button
              variant="outline"
              onClick={() => setBrowserConfirmOpen(false)}
              disabled={openingBrowser}
              data-testid="html-browser-confirm-cancel"
              className="h-7 px-2.5 text-xs"
            >
              {t("Отмена")}
            </Button>
          </div>
        </div>
      ) : null}

      {browserError ? (
        <div className="border-b border-red-500/25 bg-red-500/10 px-4 py-1.5 text-xs text-danger" data-testid="html-browser-error">
          {browserError}
        </div>
      ) : null}

      {htmlMode === "source" && saveStatus !== "idle" ? (
        <div className="flex items-center justify-end gap-2 border-b border-border bg-secondary/40 px-4 py-1.5 text-xs">
          {saveStatus === "saved" ? (
            <span className="inline-flex items-center gap-1 text-success" data-testid="editor-save-status">
              <Check className="h-3.5 w-3.5" /> {t("Сохранено")}
            </span>
          ) : saveStatus === "error" && saveError ? (
            <span className="text-danger" data-testid="editor-save-error">
              {saveError}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Content body */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {htmlMode === "preview" ? (
          loadState.status === "error" ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center" data-testid="html-preview-error" data-code={loadState.code}>
              <AlertTriangle className="h-6 w-6 text-danger" />
              <p className="max-w-md text-sm text-danger">{htmlPreviewErrorMessage(loadState.code, t)}</p>
              {loadState.code !== "too_large" && loadState.code !== "integrity_mismatch" ? (
                <Button variant="outline" onClick={() => setReloadNonce((n) => n + 1)} className="h-8 px-3 text-xs">
                  <RefreshCw className="h-3.5 w-3.5" /> {t("Перезагрузить")}
                </Button>
              ) : null}
            </div>
          ) : isCrashedOrHung ? (
            <div
              className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center"
              data-testid="html-preview-recovery"
              data-state={runtimeState}
            >
              <AlertTriangle className="h-7 w-7 text-warning" />
              <div className="max-w-md space-y-1">
                <p className="text-sm font-medium">
                  {runtimeState === "hung"
                    ? t("Страница перестала отвечать и была остановлена.")
                    : t("Процесс предпросмотра завершился с ошибкой.")}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t("Основное окно продолжает работать. Вы можете перезагрузить страницу в чистой сессии или открыть исходный код.")}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button onClick={handleReloadPreview} data-testid="html-recovery-reload" className="h-8 px-3 text-xs">
                  <RefreshCw className="h-3.5 w-3.5" /> {t("Перезагрузить")}
                </Button>
                <Button variant="outline" onClick={() => switchMode("source")} data-testid="html-recovery-source" className="h-8 px-3 text-xs">
                  <Code2 className="h-3.5 w-3.5" /> {t("Код")}
                </Button>
              </div>
            </div>
          ) : (
            <div
              ref={viewportRef}
              tabIndex={0}
              onClick={() => {
                if (previewId) void api()?.focusPagePreview?.(previewId);
              }}
              onFocus={() => {
                if (previewId) void api()?.focusPagePreview?.(previewId);
              }}
              data-testid="html-preview-host"
              data-preview-id={previewId ?? ""}
              data-runtime-state={runtimeState}
              className="relative min-h-0 flex-1 bg-background outline-none"
            >
              {loadState.status === "loading" || runtimeState === "loading" ? (
                <div className="flex h-full items-center justify-center" data-testid="html-preview-loading">
                  <SpiralMark spin className="h-5 w-5" />
                </div>
              ) : null}
            </div>
          )
        ) : htmlMode === "source" ? (
          sourceState.status === "loading" || sourceState.status === "idle" ? (
            <div className="flex flex-1 items-center justify-center py-8" data-testid="md-preview-loading">
              <SpiralMark spin className="h-5 w-5" />
            </div>
          ) : sourceState.status === "error" ? (
            <p className="px-5 py-4 text-sm text-danger" data-testid="md-preview-error">
              {previewErrorMessage(sourceState.code, t)}
            </p>
          ) : (
            <CodeEditor
              value={sourceDraft}
              path={path}
              readOnly={!canEditHtmlSource}
              largeFile={sourceState.bytes > PAGE_EDITABLE_MAX_BYTES}
              onChange={(next) => {
                setSourceDraft(next);
                setSaveStatus("idle");
                setSaveError(null);
              }}
              onSave={() => void handleSaveHtmlSource()}
            />
          )
        ) : (
          <PageReportView
            report={report}
            loading={reportLoading}
            error={reportError}
            pageMeta={page}
            electronVersion={actualElectron}
            onRetry={() => setReportNonce((n) => n + 1)}
          />
        )}
      </div>
    </aside>
  );
}

function FileContentPane({
  path,
  spaceId,
  canEdit = true,
  highlightQuery,
  onClose,
  onOpenExternal,
  onSave,
  onSaved,
}: {
  path: string;
  spaceId?: string;
  canEdit?: boolean;
  highlightQuery?: string;
  onClose: () => void;
  onOpenExternal?: () => void;
  onSave?: () => void;
  onSaved?: (file: SpaceFileView) => void;
}) {
  const t = useT();
  const occluded = usePagePreviewOccluded();
  const contentRef = useRef<HTMLDivElement>(null);
  const isMd = isMarkdownPath(path);
  const isJson = /\.json$/i.test(path);
  const lang = languageForPath(path);

  const [state, setState] = useState<PreviewState>({ status: "loading" });
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<"preview" | "edit">(isMd ? "preview" : "edit");
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setMode(isMarkdownPath(path) ? "preview" : "edit");
    setSaving(false);
    setSaveStatus("idle");
    setSaveError(null);
  }, [path, spaceId]);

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
    setDraft("");
    const req = isTextPreviewablePath(path)
      ? api()?.readSpaceText?.(path, spaceId) ?? api()?.readSpaceMarkdown?.(path, spaceId)
      : api()?.readSpacePreview?.(path, spaceId);
    if (!req) {
      setState({ status: "error", code: "failed" });
      return () => {
        cancelled = true;
      };
    }
    void req.then(
      (r) => {
        if (cancelled) return;
        if (!r.ok) {
          setState({ status: "error", code: r.error.code });
        } else if (typeof r.value === "string") {
          setState({ status: "ready", text: r.value });
          setDraft(r.value);
        } else {
          setState({ status: "readonly", preview: r.value });
        }
      },
      () => {
        if (!cancelled) setState({ status: "error", code: "failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [path, spaceId]);

  useEffect(() => {
    if (!highlightQuery?.trim()) return;
    if (state.status !== "ready" && state.status !== "readonly") return;
    const firstMark = contentRef.current?.querySelector<HTMLElement>('mark[data-search-match="true"]');
    firstMark?.scrollIntoView?.({ block: "center" });
  }, [highlightQuery, mode, state]);

  const dirty = state.status === "ready" && draft !== state.text;

  let jsonError: string | null = null;
  if (isJson && state.status === "ready" && draft.trim().length > 0) {
    try {
      JSON.parse(draft);
    } catch (e) {
      jsonError = e instanceof Error ? e.message : t("Некорректный JSON");
    }
  }

  const handleFormatJson = () => {
    if (!isJson || !canEdit || state.status !== "ready") return;
    try {
      const formatted = JSON.stringify(JSON.parse(draft), null, 2);
      setDraft(formatted);
      setSaveStatus("idle");
      setSaveError(null);
    } catch {
      // JSON syntax error is already shown below the pane.
    }
  };

  const handleSaveToSpace = useCallback(async () => {
    if (!canEdit || saving || !dirty || state.status !== "ready") return;
    const write = api()?.writeSpaceText;
    if (!write) return;
    setSaving(true);
    setSaveStatus("idle");
    setSaveError(null);
    try {
      const r = await write(path, draft, spaceId);
      if (r.ok) {
        setState({ status: "ready", text: draft });
        setSaveStatus("saved");
        onSaved?.(r.value);
      } else {
        setSaveStatus("error");
        setSaveError(r.error.code === "forbidden" ? t("Только просмотр: нет прав на изменение файла.") : t("Не удалось сохранить изменения."));
      }
    } catch {
      setSaveStatus("error");
      setSaveError(t("Не удалось сохранить изменения."));
    } finally {
      setSaving(false);
    }
  }, [canEdit, dirty, draft, onSaved, path, saving, spaceId, state.status, t]);

  return (
    <aside
      aria-label={fileName(path)}
      data-testid="file-preview-pane"
      className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-l border-border bg-card"
    >
      <div className="flex max-h-[45%] shrink-0 flex-wrap items-center justify-between gap-2 overflow-y-auto border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-semibold tracking-tight" data-testid="md-preview-title">
              {fileName(path)}
            </h2>
            <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 font-mono text-[11px] text-muted-foreground" data-testid="editor-language">
              {isTextPreviewablePath(path) ? lang.label : fileName(path).split(".").pop()?.toUpperCase()}
            </span>
            {!canEdit ? (
              <span className="shrink-0 rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground" data-testid="editor-readonly-badge">
                {t("Только чтение")}
              </span>
            ) : null}
          </div>
          <p className="truncate text-xs text-muted-foreground" title={path} data-testid="md-preview-path">
            {path}
          </p>
        </div>
        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
          {isMd && state.status === "ready" ? (
            <div className="flex max-w-full flex-wrap items-center rounded-2xl border border-border bg-background p-0.5">
              <button
                type="button"
                onClick={() => setMode("preview")}
                data-testid="editor-mode-preview"
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs transition-colors",
                  mode === "preview" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Eye className="h-3 w-3" /> {t("Предпросмотр")}
              </button>
              <button
                type="button"
                onClick={() => setMode("edit")}
                data-testid="editor-mode-edit"
                className={cn(
                  "inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-xs transition-colors",
                  mode === "edit" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Code2 className="h-3 w-3" /> {t("Код")}
              </button>
            </div>
          ) : null}
          {isJson && canEdit && state.status === "ready" ? (
            <Button
              variant="outline"
              onClick={handleFormatJson}
              disabled={jsonError !== null}
              data-testid="editor-format-json"
              className="h-8 px-2.5 text-xs"
            >
              <Wand2 className="h-3.5 w-3.5" /> {t("Форматировать")}
            </Button>
          ) : null}
          {canEdit && state.status === "ready" ? (
            <Button
              onClick={() => void handleSaveToSpace()}
              disabled={!dirty || saving}
              data-testid="editor-save-space"
              className="h-8 px-2.5 text-xs"
            >
              <Save className="h-3.5 w-3.5" /> {saving ? t("Сохранение…") : t("Сохранить в пространство")}
            </Button>
          ) : null}
          {onOpenExternal ? (
            <Button variant="outline" onClick={onOpenExternal} data-testid="md-preview-open-external" className="h-8 px-2.5 text-xs">
              <ExternalLink className="h-3.5 w-3.5" /> {t("Открыть в системе")}
            </Button>
          ) : null}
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

      {jsonError || saveStatus !== "idle" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-secondary/40 px-4 py-1.5 text-xs">
          {jsonError ? (
            <span className="truncate text-warning" data-testid="editor-json-error">
              JSON: {jsonError}
            </span>
          ) : (
            <span />
          )}
          {saveStatus === "saved" ? (
            <span className="inline-flex items-center gap-1 text-success" data-testid="editor-save-status">
              <Check className="h-3.5 w-3.5" /> {t("Сохранено")}
            </span>
          ) : saveStatus === "error" && saveError ? (
            <span className="text-danger" data-testid="editor-save-error">
              {saveError}
            </span>
          ) : null}
        </div>
      ) : null}

      <div ref={contentRef} className="min-h-0 flex-1 overflow-hidden">
        {state.status === "loading" ? (
          <div className="flex justify-center py-8" data-testid="md-preview-loading">
            <SpiralMark spin className="h-5 w-5" />
          </div>
        ) : state.status === "error" ? (
          <p className="px-5 py-4 text-sm text-danger" data-testid="md-preview-error">
            {previewErrorMessage(state.code, t)}
          </p>
        ) : state.status === "readonly" ? (
          state.preview.kind === "image" ? (
            <img
              className="h-full w-full object-contain p-4"
              alt={fileName(path)}
              src={state.preview.dataUrl}
              onError={() => setState({ status: "error", code: "unsupported" })}
            />
          ) : (
            <pre dir="auto" className="h-full overflow-auto p-5 font-sans text-base leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" data-testid="document-preview">
              {highlightQuery?.trim() ? (
                <HighlightedText text={state.preview.text} ranges={findQueryRanges(state.preview.text, highlightQuery)} />
              ) : (
                state.preview.text
              )}
            </pre>
          )
        ) : isMd && mode === "preview" ? (
          <div className="h-full overflow-y-auto px-5 py-4 text-sm leading-relaxed" data-testid="md-preview-content">
            <Markdown text={draft} openLink={(url) => void api()?.openLink(url)} highlightQuery={highlightQuery} />
          </div>
        ) : (
          <CodeEditor
            value={draft}
            path={path}
            readOnly={!canEdit}
            highlightQuery={highlightQuery}
            onChange={(next) => {
              setDraft(next);
              setSaveStatus("idle");
              setSaveError(null);
            }}
            onSave={() => void handleSaveToSpace()}
          />
        )}
      </div>
    </aside>
  );
}
