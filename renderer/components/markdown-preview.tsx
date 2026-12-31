"use client";

import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import type { ContextLevel, PreviewAnchor } from "../../src/shared/context";
import type { SpaceFilePreview } from "../../src/shared/space-files";
import { api, type SpaceFileView } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { ShareButton } from "./file-sharing";
import { ContextMetaBadges } from "@/components/context-meta-badges";
import { ImagePreviewPane } from "@/components/image-preview";
import { PageBuildPane, type PageBuildPaneProps } from "@/components/page-build-pane";
import { PdfPagesPreviewPane } from "@/components/pdf-pages-preview";
import { TablePreviewPane } from "@/components/table-preview";
import { Markdown } from "@/lib/markdown";
import { findQueryRanges, HighlightedText } from "@/lib/search-highlight";
import { cn, fileName, isDocxPath, isHtmlPath, isImagePath, isPdfPath, isTabularPath, isTextPreviewablePath } from "@/lib/utils";
import { languageLabelForPath } from "@/components/code-editor-language";
import type { Artifact } from "../../src/shared/space-files";
import { useArtifactUpdate } from "./use-artifact-update";
import { usePagePreviewOccluded } from "@/components/page-preview-occlusion";
import { PageReportView } from "@/components/page-report-view";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

const LazyCodeEditor = lazy(() => import("@/components/code-editor").then((m) => ({ default: m.CodeEditor })));
const LazyDocxEditorPane = lazy(() => import("@/components/docx-editor").then((m) => ({ default: m.DocxEditorPane })));

export { isDocxPath, isHtmlPath, isImagePath, isPdfPath, isTabularPath, isTextPreviewablePath };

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
// Local lesson documents have no storage path, download or edit capability.
interface LessonPreview {
  lesson: { name: string; body: React.ReactNode };
  onClose: () => void;
}
type PreviewProps = LessonPreview | PageBuildPaneProps | Omit<Parameters<typeof StoredFilePreviewPane>[0], "moving">;
type PreviewPhase = "opening" | "open" | "leaving" | "entering" | "closing";
const previewKey = (p: PreviewProps) =>
  "lesson" in p ? "lesson:" + p.lesson.name : "progress" in p
    ? "build:" + p.progress.runId
    : `file:${p.spaceId ?? ""}:${p.sourceScope ?? ""}:${p.versionId ?? ""}:${p.path}`;
const motionEnabled = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches;

export function FilePreviewPane(props: PreviewProps) {
  const [phase, setPhase] = useState<PreviewPhase>(() => motionEnabled() ? "opening" : "open");
  // Retain the current editor and its callbacks until it is completely off-screen.
  const [shown, setShown] = useState(props);
  const latest = useRef(props);
  const sameFile = previewKey(shown) === previewKey(props);
  const moving = phase !== "open";

  useLayoutEffect(() => {
    latest.current = props;
    if (sameFile || phase === "leaving") return;
    if (!motionEnabled()) setShown(props);
    else if (phase === "open") setPhase("leaving");
  }, [props, phase, sameFile]);

  const close = useCallback(() => {
    if (motionEnabled()) setPhase("closing");
    else latest.current.onClose();
  }, []);
  const finish = useCallback(() => {
    if (phase === "closing") latest.current.onClose();
    else if (phase === "leaving") {
      setShown(latest.current);
      setPhase("entering");
    } else setPhase("open");
  }, [phase]);

  // Handle interrupted transitions and windows hidden by the OS.
  // Arm the safety timeout only after two animation frames so lazy chunk load
  // before first paint cannot expire the timer before the 540ms CSS slide starts.
  useEffect(() => {
    if (!moving) return;
    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;
    let timer: number | undefined;
    const arm = () => {
      if (cancelled) return;
      timer = window.setTimeout(finish, 700);
    };
    if (typeof window.requestAnimationFrame === "function") {
      raf1 = window.requestAnimationFrame(() => {
        if (cancelled) return;
        raf2 = window.requestAnimationFrame(arm);
      });
    } else {
      arm();
    }
    return () => {
      cancelled = true;
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [finish, moving]);

  const current = sameFile ? props : shown;
  return (
    <div className="preview-motion h-full min-w-0 w-[60%] shrink-0" data-phase={phase}>
      <div className="preview-surface absolute inset-y-0 right-0 w-[60%] bg-card" data-phase={phase}
        onTransitionEnd={(e) => {
          if (e.target === e.currentTarget && e.propertyName === "transform") finish();
        }}>
        {"lesson" in current
          ? <LessonDocument lesson={current.lesson} onClose={close} />
          : "progress" in current
          ? <PageBuildPane {...current} onClose={close} />
          : <StoredFilePreviewPane {...current} moving={moving} onClose={close}
              onPathChange={(path, page) => {
                // Save As and live agent revisions update the current editor in place.
                setShown({ ...current, path, page });
                current.onPathChange?.(path, page);
              }} />}
      </div>
    </div>
  );
}

function LessonDocument({ lesson, onClose }: LessonPreview) {
  const t = useT();
  return (
    <aside data-testid="file-preview-pane" aria-label={lesson.name}
      className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-l border-border bg-card">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <FileCheck2 className="size-5 text-brand" aria-hidden />
        <strong className="min-w-0 flex-1 truncate text-sm">{lesson.name}</strong>
        <button type="button" onClick={onClose} aria-label={t("Закрыть")} title={t("Закрыть")}
          className="rounded-lg p-2 hover:bg-accent"><X className="size-4" aria-hidden /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4 lg:p-8">
        <article className="mx-auto min-h-[85%] max-w-xl space-y-6 border border-border bg-background p-6 shadow-sm lg:p-12">
          {lesson.body}
        </article>
      </div>
    </aside>
  );
}

function StoredFilePreviewPane({
  moving,
  path,
  spaceId,
  sourceScope,
  versionId,
  threadId,
  conversationId,
  canEdit = true,
  page,
  reportPath,
  highlightQuery,
  anchor,
  verified,
  contextLevel,
  departmentName,
  expiresAt,
  expired,
  onClose,
  onOpenExternal,
  onSave,
  onSaved,
  onPathChange,
  onReviseWithAgent,
}: {
  moving: boolean;
  path: string;
  spaceId?: string;
  sourceScope?: string;
  versionId?: string;
  threadId?: string;
  conversationId?: string;
  canEdit?: boolean;
  page?: ArtifactPageMeta;
  reportPath?: string;
  highlightQuery?: string;
  anchor?: PreviewAnchor;
  verified?: boolean;
  contextLevel?: ContextLevel;
  departmentName?: string;
  expiresAt?: string;
  expired?: boolean;
  onClose: () => void;
  onOpenExternal?: () => void;
  onSave?: () => void;
  onSaved?: (file: SpaceFileView) => void;
  onPathChange?: (nextPath: string, page?: ArtifactPageMeta) => void;
  onReviseWithAgent?: (docPath: string) => void;
}) {
  const safeOpenExternal = !sourceScope ? onOpenExternal : undefined;
  const safeSave = !sourceScope ? onSave : undefined;

  if (isHtmlPath(path)) {
    return (
      <HtmlFilePreviewPane
        moving={moving}
        onPathChange={onPathChange}
        path={path}
        spaceId={spaceId}
        canEdit={canEdit}
        page={page}
        reportPath={reportPath}
        onClose={onClose}
        onSave={safeSave}
        onSaved={onSaved}
      />
    );
  }
  if (isPdfPath(path) && (anchor?.kind === "pdf" || anchor?.kind === "image" || typeof api()?.readSpaceBlocks === "function" || typeof api()?.readSpacePreview !== "function")) {
    return (
      <PdfPagesPreviewPane
        path={path}
        spaceId={spaceId}
        sourceScope={sourceScope}
        versionId={versionId}
        threadId={threadId}
        conversationId={conversationId}
        anchor={anchor}
        highlightQuery={highlightQuery}
        verified={verified}
        contextLevel={contextLevel}
        departmentName={departmentName}
        expiresAt={expiresAt}
        expired={expired}
        onClose={onClose}
        onOpenExternal={safeOpenExternal}
        onSave={safeSave}
      />
    );
  }
  if (isImagePath(path)) {
    return (
      <ImagePreviewPane
        path={path}
        spaceId={spaceId}
        sourceScope={sourceScope}
        versionId={versionId}
        threadId={threadId}
        conversationId={conversationId}
        anchor={anchor}
        highlightQuery={highlightQuery}
        verified={verified}
        contextLevel={contextLevel}
        departmentName={departmentName}
        expiresAt={expiresAt}
        expired={expired}
        onClose={onClose}
        onOpenExternal={safeOpenExternal}
        onSave={safeSave}
      />
    );
  }
  if (isTabularPath(path)) {
    return (
      <TablePreviewPane
        path={path}
        spaceId={spaceId}
        sourceScope={sourceScope}
        versionId={versionId}
        threadId={threadId}
        conversationId={conversationId}
        anchor={anchor}
        highlightQuery={highlightQuery}
        verified={verified}
        contextLevel={contextLevel}
        departmentName={departmentName}
        expiresAt={expiresAt}
        expired={expired}
        onClose={onClose}
        onOpenExternal={safeOpenExternal}
        onSave={safeSave}
      />
    );
  }
  if (isDocxPath(path) && !sourceScope && !versionId) {
    const docAnchor = anchor?.kind === "doc" ? anchor : undefined;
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
          anchorHeading={docAnchor?.heading}
          anchorQuote={docAnchor?.quote}
          onClose={onClose}
          onSave={safeSave}
          onSaved={onSaved}
          onPathChange={onPathChange}
          onReviseWithAgent={onReviseWithAgent}
        />
      </Suspense>
    );
  }
  return (
    <FileContentPane
      key={`${path}:${sourceScope ?? ""}:${versionId ?? ""}`}
      path={path}
      spaceId={spaceId}
      sourceScope={sourceScope}
      versionId={versionId}
      threadId={threadId}
      conversationId={conversationId}
      canEdit={canEdit && !sourceScope && !versionId && isTextPreviewablePath(path)}
      highlightQuery={highlightQuery}
      anchor={anchor}
      verified={verified}
      contextLevel={contextLevel}
      departmentName={departmentName}
      expiresAt={expiresAt}
      expired={expired}
      onClose={onClose}
      onOpenExternal={safeOpenExternal}
      onSave={safeSave}
      onSaved={onSaved}
    />
  );
}

function RevisionNotice({ reload, saving }: { reload: () => void; saving: boolean }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-500/10 px-4 py-2 text-xs" data-testid="revision-notice">
      {t("Конфликт версий: файл был обновлён на сервере. Ваши правки сохранены в редакторе.")}
      <Button variant="outline" disabled={saving} onClick={reload}>{t("Загрузить последнюю")}</Button>
    </div>
  );
}

function HtmlFilePreviewPane({
  moving,
  onPathChange,
  path,
  spaceId,
  canEdit,
  page,
  reportPath,
  onClose,
  onSave,
  onSaved,
}: {
  moving: boolean;
  onPathChange?: (nextPath: string, page?: ArtifactPageMeta) => void;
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

  const nativePreview = api()?.capabilities?.nativePreview !== false;
  const [htmlMode, setHtmlMode] = useState<"preview" | "source" | "report">(nativePreview ? "preview" : "source");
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
  const [pending, setPending] = useState<Artifact | null>(null);
  const [revision, setRevision] = useState(0);
  const applyRevision = (artifact: Artifact) => {
    setPending(null);
    setRevision((n) => n + 1);
    onPathChange?.(artifact.path, artifact.page);
  };
  const sourceDirty = sourceState.status === "ready" && sourceDraft !== sourceState.text;
  useArtifactUpdate(path, spaceId, (artifact) => {
    if (sourceDirty || savingSource) setPending(artifact);
    else applyRevision(artifact);
  });
  const sourceKey = `${spaceId ?? ""}:${path}`;
  const sourceLoadedKeyRef = useRef<string | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Reset UI mode & local drafts when target changes.
  useEffect(() => {
    sourceLoadedKeyRef.current = null;
    setPending(null);
    setHtmlMode(nativePreview ? "preview" : "source");
    setSourceState({ status: "idle" });
    setSourceDraft("");
    setSavingSource(false);
    setSaveStatus("idle");
    setSaveError(null);
    setBrowserConfirmOpen(false);
    setBrowserError(null);
    needsPreviewReloadRef.current = false;
  }, [path, spaceId, page?.sha256, resolvedReportPath, revision]);

  // Open and dispose isolated main-process WebContentsView.
  useEffect(() => {
    let cancelled = false;
    let openedId: string | null = null;
    activePreviewIdRef.current = null;
    setLoadState({ status: "loading" });
    setRuntimeState("loading");

    if (!nativePreview) return;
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
  }, [path, spaceId, page?.sha256, resolvedReportPath, reloadNonce, revision]);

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
  }, [resolvedReportPath, spaceId, reportNonce, revision, t]);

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
    const surface = moving ? host.closest(".preview-surface") : null;
    const split = surface?.closest(".preview-split");
    let frameId: number | null = null;

    const sendBounds = () => {
      frameId = null;
      const el = viewportRef.current;
      if (!el || activePreviewIdRef.current !== previewId) return;
      const r = el.getBoundingClientRect();
      // A native WebContentsView is outside the DOM compositor. Track the
      // actual transform only for the duration of a slide.
      const slideX = surface && split ? Math.max(0, surface.getBoundingClientRect().right - split.getBoundingClientRect().right) : 0;
      void api()?.setPagePreviewBounds?.({
        previewId,
        bounds: {
          x: Math.max(0, r.left - slideX),
          ...(slideX ? { slideX } : {}),
          y: Math.max(0, r.top),
          width: Math.max(0, r.width),
          height: Math.max(0, r.height),
        },
      });
      if (surface) frameId = requestAnimationFrame(sendBounds);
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
  }, [previewId, shouldShowNative, moving, hasElectronMismatch, browserConfirmOpen, browserError]);

  const canEditHtmlSource = !hasAgentMetadata && canEdit && sourceState.status === "ready" && sourceState.editable;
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
            {nativePreview && <button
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
            </button>}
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

          {nativePreview && <Button
            variant="outline"
            onClick={() => {
              setBrowserError(null);
              setBrowserConfirmOpen((v) => !v);
            }}
            data-testid="html-preview-open-browser"
            className="h-8 px-2.5 text-xs"
          >
            <ExternalLink className="h-3.5 w-3.5" /> {t("Открыть в браузере")}
          </Button>}
          {onSave && <ShareButton path={path} spaceId={spaceId}/>}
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

      {pending && <RevisionNotice saving={savingSource} reload={() => applyRevision(pending)} />}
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
            <Suspense
              fallback={
                <div className="flex h-full items-center justify-center py-8" data-testid="code-editor-loading">
                  <SpiralMark spin className="h-5 w-5" />
                </div>
              }
            >
              <LazyCodeEditor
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
            </Suspense>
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
  sourceScope,
  versionId,
  threadId,
  conversationId,
  canEdit = true,
  highlightQuery,
  anchor,
  verified,
  contextLevel,
  departmentName,
  expiresAt,
  expired,
  onClose,
  onOpenExternal,
  onSave,
  onSaved,
}: {
  path: string;
  spaceId?: string;
  sourceScope?: string;
  versionId?: string;
  threadId?: string;
  conversationId?: string;
  canEdit?: boolean;
  highlightQuery?: string;
  anchor?: PreviewAnchor;
  verified?: boolean;
  contextLevel?: ContextLevel;
  departmentName?: string;
  expiresAt?: string;
  expired?: boolean;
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
  const langLabel = languageLabelForPath(path);
  const jumpToLine = anchor?.kind === "code" ? anchor.lineStart : undefined;
  const anchorQuote =
    anchor && (anchor.kind === "code" || anchor.kind === "doc" || anchor.kind === "pdf") ? anchor.quote : undefined;
  const effectiveHighlightQuery = anchorQuote ?? (anchor?.kind === "doc" ? anchor.heading : undefined) ?? highlightQuery;

  const [state, setState] = useState<PreviewState>({ status: "loading" });
  const [blocksMeta, setBlocksMeta] = useState<{ verified?: boolean; expiresAt?: string } | null>(null);
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<"preview" | "edit">(isMd && !jumpToLine ? "preview" : "edit");
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);

  const dirty = state.status === "ready" && draft !== state.text;
  const [pending, setPending] = useState(false);
  const [revision, setRevision] = useState(0);
  const reload = () => {
    setPending(false);
    setSaveStatus("idle");
    setRevision((n) => n + 1);
  };
  useArtifactUpdate(path, spaceId, () => {
    if (dirty || saving) setPending(true);
    else reload();
  });

  useEffect(() => {
    setMode(isMarkdownPath(path) && !jumpToLine ? "preview" : "edit");
    setSaving(false);
    setSaveStatus("idle");
    setSaveError(null);
  }, [jumpToLine, path, spaceId]);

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
    setBlocksMeta(null);
    const crossScope = Boolean(
      (sourceScope && sourceScope !== (spaceId ? `shared:${spaceId}` : undefined)) || versionId,
    );
    if (crossScope && api()?.readSpaceBlocks) {
      void api()!
        .readSpaceBlocks(path, spaceId, {
          ...(sourceScope ? { sourceScope } : {}),
          ...(versionId ? { versionId } : {}),
          ...(threadId ? { threadId } : {}),
          ...(conversationId ? { conversationId } : {}),
        })
        .then(
          (r) => {
            if (cancelled) return;
            if (!r.ok) {
              setState({ status: "error", code: r.error.code });
            } else {
              const joined = r.value.blocks.map((b) => b.text).filter(Boolean).join("\n\n");
              if (r.value.verified !== undefined || r.value.expiresAt !== undefined) {
                setBlocksMeta({ verified: r.value.verified, expiresAt: r.value.expiresAt });
              }
              if (!isTextPreviewablePath(path)) {
                setState({ status: "readonly", preview: { kind: "document", text: joined } });
              } else {
                setState({ status: "ready", text: joined });
                setDraft(joined);
              }
            }
          },
          () => {
            if (!cancelled) setState({ status: "error", code: "failed" });
          },
        );
      return () => {
        cancelled = true;
      };
    }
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
  }, [conversationId, path, revision, sourceScope, spaceId, threadId, versionId]);

  useEffect(() => {
    if (!effectiveHighlightQuery?.trim()) return;
    if (state.status !== "ready" && state.status !== "readonly") return;
    const firstMark = contentRef.current?.querySelector<HTMLElement>('mark[data-search-match="true"]');
    firstMark?.scrollIntoView?.({ block: "center" });
  }, [effectiveHighlightQuery, mode, state]);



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
      className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-s border-border bg-card"
    >
      <div className="flex max-h-[45%] shrink-0 flex-wrap items-center justify-between gap-2 overflow-y-auto border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="truncate text-sm font-semibold tracking-tight" data-testid="md-preview-title">
              {fileName(path)}
            </h2>
            <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 font-mono text-[11px] text-muted-foreground" data-testid="editor-language">
              {isTextPreviewablePath(path) ? langLabel : fileName(path).split(".").pop()?.toUpperCase()}
            </span>
            <ContextMetaBadges
              level={contextLevel}
              scope={sourceScope}
              departmentName={departmentName}
              verified={verified ?? blocksMeta?.verified}
              expiresAt={expiresAt ?? blocksMeta?.expiresAt}
              expired={expired}
              showExpiryDate
            />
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
          {onSave && !sourceScope && <ShareButton path={path} spaceId={spaceId}/>}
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

      {pending && <RevisionNotice saving={saving} reload={reload} />}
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
              {effectiveHighlightQuery?.trim() ? (
                <HighlightedText text={state.preview.text} ranges={findQueryRanges(state.preview.text, effectiveHighlightQuery)} />
              ) : (
                state.preview.text
              )}
            </pre>
          )
        ) : isMd && mode === "preview" ? (
          <div className="h-full overflow-y-auto px-5 py-4 text-sm leading-relaxed" data-testid="md-preview-content">
            <Markdown text={draft} openLink={(url) => void api()?.openLink(url)} highlightQuery={effectiveHighlightQuery} />
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center py-8" data-testid="code-editor-loading">
                <SpiralMark spin className="h-5 w-5" />
              </div>
            }
          >
            <LazyCodeEditor
              value={draft}
              path={path}
              readOnly={!canEdit}
              highlightQuery={effectiveHighlightQuery}
              jumpToLine={jumpToLine}
              onChange={(next) => {
                setDraft(next);
                setSaveStatus("idle");
                setSaveError(null);
              }}
              onSave={() => void handleSaveToSpace()}
            />
          </Suspense>
        )}
      </div>
    </aside>
  );
}
