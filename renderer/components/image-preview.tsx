"use client";
import { ShareButton } from "./file-sharing";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, ExternalLink, FileText, Image as ImageIcon, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import type { ContextBlock, ContextLevel, PreviewAnchor } from "../../src/shared/context";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { findQueryRanges, HighlightedText } from "@/lib/search-highlight";
import { cn, fileName } from "@/lib/utils";
import { ContextMetaBadges } from "@/components/context-meta-badges";
import { usePagePreviewOccluded } from "@/components/page-preview-occlusion";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

export type NormalizedPreviewBbox = readonly [number, number, number, number];

const ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 300] as const;
type ZoomPercent = (typeof ZOOM_STEPS)[number];

/** Static Tailwind width classes for CSP-safe discrete zoom (`style-src 'self'`, zero inline `style="..."`). */
const ZOOM_WIDTH_CLASS: Readonly<Record<ZoomPercent, string>> = {
  50: "w-[50%]",
  75: "w-[75%]",
  100: "w-full",
  125: "w-[125%]",
  150: "w-[150%]",
  200: "w-[200%]",
  300: "w-[300%]",
};

/** Validates a normalized `[x1, y1, x2, y2]` bounding box in `[0, 1]`; returns null for malformed or degenerate inputs. */
export function normalizePreviewBbox(raw: readonly number[] | undefined): NormalizedPreviewBbox | null {
  if (!raw || raw.length !== 4) return null;
  const [x1, y1, x2, y2] = raw;
  if (
    x1 === undefined ||
    y1 === undefined ||
    x2 === undefined ||
    y2 === undefined ||
    !Number.isFinite(x1) ||
    !Number.isFinite(y1) ||
    !Number.isFinite(x2) ||
    !Number.isFinite(y2)
  ) {
    return null;
  }
  if (x1 < 0 || y1 < 0 || x2 > 1 || y2 > 1) return null;
  if (x2 - x1 < 0.005 || y2 - y1 < 0.005) return null;
  return [x1, y1, x2, y2];
}

type ImageLoadState =
  | { status: "loading" }
  | { status: "ready"; dataUrl: string }
  | { status: "error"; code: string };

/**
 * Inline raster image preview inside the 60% right-hand split pane (`w-[60%]`, NO modals/popups per AGENTS.md).
 * Provides CSP-safe discrete zoom (`50%`–`300%`), normalized SVG `bbox` highlight overlay, and an optional
 * collapsible «Распознанный текст» panel loaded lazily from `space.readBlocks` without ML jargon.
 */
export function ImagePreviewPane({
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
}: {
  path: string;
  spaceId?: string;
  sourceScope?: string;
  versionId?: string;
  threadId?: string;
  conversationId?: string;
  anchor?: PreviewAnchor;
  highlightQuery?: string;
  verified?: boolean;
  contextLevel?: ContextLevel;
  departmentName?: string;
  expiresAt?: string;
  expired?: boolean;
  onClose: () => void;
  onOpenExternal?: () => void;
  onSave?: () => void;
}) {
  const t = useT();
  const occluded = usePagePreviewOccluded();
  const scrollRef = useRef<HTMLDivElement>(null);
  const overlayRectRef = useRef<SVGRectElement>(null);

  const [state, setState] = useState<ImageLoadState>({ status: "loading" });
  const [blocks, setBlocks] = useState<readonly ContextBlock[]>([]);
  const [blocksMeta, setBlocksMeta] = useState<{ verified?: boolean; expiresAt?: string } | null>(null);
  const [showText, setShowText] = useState(false);
  const [zoomIdx, setZoomIdx] = useState<number>(ZOOM_STEPS.indexOf(100));
  const [selectedBlockIndex, setSelectedBlockIndex] = useState<number | null>(null);

  const anchorBbox = useMemo(
    () => (anchor?.kind === "image" ? normalizePreviewBbox(anchor.bbox) : null),
    [anchor],
  );
  const effectiveQuote = useMemo(() => {
    if (anchor && (anchor.kind === "image" || anchor.kind === "doc" || anchor.kind === "pdf" || anchor.kind === "code")) {
      return (anchor.quote ?? highlightQuery ?? "").trim();
    }
    return (highlightQuery ?? "").trim();
  }, [anchor, highlightQuery]);

  // Reset selected block and zoom when target file/anchor changes.
  useEffect(() => {
    setSelectedBlockIndex(null);
    setZoomIdx(ZOOM_STEPS.indexOf(100));
    setShowText(false);
  }, [path, spaceId, anchor]);

  const zoom = ZOOM_STEPS[zoomIdx] ?? 100;
  const zoomOut = useCallback(() => setZoomIdx((i) => Math.max(0, i - 1)), []);
  const zoomIn = useCallback(() => setZoomIdx((i) => Math.min(ZOOM_STEPS.length - 1, i + 1)), []);
  const resetZoom = useCallback(() => setZoomIdx(ZOOM_STEPS.indexOf(100)), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || occluded) return;
      const target = e.target as HTMLElement | null;
      const inInput = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (inInput) return;
      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        zoomIn();
      } else if (e.key === "-") {
        e.preventDefault();
        zoomOut();
      } else if (e.key === "0") {
        e.preventDefault();
        resetZoom();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [occluded, onClose, resetZoom, zoomIn, zoomOut]);

  // Load image preview data URL immediately.
  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    const req = api()?.readSpacePreview?.(path, spaceId);
    if (!req) {
      setState({ status: "error", code: "unavailable" });
      return undefined;
    }
    void req.then(
      (r) => {
        if (cancelled) return;
        if (r.ok && r.value.kind === "image") {
          setState({ status: "ready", dataUrl: r.value.dataUrl });
        } else if (!r.ok) {
          setState({ status: "error", code: r.error.code });
        } else {
          setState({ status: "error", code: "unsupported" });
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

  // Lazily load recognized blocks (best-effort; never blocks or fails image rendering).
  useEffect(() => {
    let cancelled = false;
    setBlocks([]);
    setBlocksMeta(null);
    const hasOpts = Boolean(sourceScope || versionId || threadId || conversationId);
    const req = hasOpts
      ? api()?.readSpaceBlocks?.(path, spaceId, {
          ...(sourceScope ? { sourceScope } : {}),
          ...(versionId ? { versionId } : {}),
          ...(threadId ? { threadId } : {}),
          ...(conversationId ? { conversationId } : {}),
        })
      : api()?.readSpaceBlocks?.(path, spaceId);
    if (!req) return undefined;
    void req.then(
      (r) => {
        if (cancelled) return;
        if (r.ok) {
          if (Array.isArray(r.value.blocks)) {
            setBlocks(r.value.blocks.filter((b) => b.text.trim().length > 0));
          }
          if (r.value.verified !== undefined || r.value.expiresAt !== undefined) {
            setBlocksMeta({ verified: r.value.verified, expiresAt: r.value.expiresAt });
          }
        }
      },
      () => {
        // Non-fatal: image still renders cleanly without recognized text blocks.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [conversationId, path, sourceScope, spaceId, threadId, versionId]);

  const activeBbox: NormalizedPreviewBbox | null = useMemo(() => {
    if (selectedBlockIndex !== null) {
      const selected = blocks.find((b) => b.blockIndex === selectedBlockIndex);
      if (selected?.anchor.kind === "image") {
        const b = normalizePreviewBbox(selected.anchor.bbox);
        if (b) return b;
      }
    }
    return anchorBbox;
  }, [anchorBbox, blocks, selectedBlockIndex]);

  useEffect(() => {
    if (state.status !== "ready" || !activeBbox) return;
    overlayRectRef.current?.scrollIntoView?.({ block: "center", inline: "center" });
  }, [activeBbox, state.status, zoom]);

  const extLabel = fileName(path).split(".").pop()?.toUpperCase() || "IMG";

  return (
    <aside
      aria-label={fileName(path)}
      data-testid="file-preview-pane"
      data-preview-kind="image"
      data-zoom={String(zoom)}
      className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-s border-border bg-card"
    >
      <div className="flex max-h-[45%] shrink-0 flex-wrap items-center justify-between gap-2 overflow-y-auto border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex flex-wrap items-center gap-2">
            <ImageIcon className="h-4 w-4 shrink-0 text-brand" />
            <h2 className="truncate text-sm font-semibold tracking-tight" data-testid="md-preview-title">
              {fileName(path)}
            </h2>
            <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 font-mono text-[11px] text-muted-foreground" data-testid="editor-language">
              {extLabel}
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
          </div>
          <p className="truncate text-xs text-muted-foreground" title={path} data-testid="md-preview-path">
            {path}
          </p>
        </div>

        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
          {state.status === "ready" ? (
            <div className="flex items-center gap-0.5 rounded-xl border border-border bg-background px-1 py-0.5 text-xs" data-testid="image-zoom-controls">
              <button
                type="button"
                disabled={zoomIdx <= 0}
                onClick={zoomOut}
                data-testid="image-zoom-out"
                title={t("Уменьшить")}
                aria-label={t("Уменьшить")}
                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={resetZoom}
                data-testid="image-zoom-reset"
                title={t("По ширине")}
                aria-label={t("По ширине")}
                className="inline-flex h-6 min-w-12 items-center justify-center gap-1 rounded-md px-1.5 font-mono text-[11px] text-foreground tabular-nums transition-colors hover:bg-accent"
              >
                <span>{zoom}%</span>
                {zoom !== 100 ? <RotateCcw className="h-3 w-3 text-muted-foreground" /> : null}
              </button>
              <button
                type="button"
                disabled={zoomIdx >= ZOOM_STEPS.length - 1}
                onClick={zoomIn}
                data-testid="image-zoom-in"
                title={t("Увеличить")}
                aria-label={t("Увеличить")}
                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : null}

          {blocks.length > 0 ? (
            <Button
              variant={showText ? "default" : "outline"}
              onClick={() => setShowText((v) => !v)}
              data-testid="image-recognized-text-toggle"
              aria-expanded={showText}
              className="h-8 px-2.5 text-xs"
            >
              <FileText className="h-3.5 w-3.5" /> {t("Распознанный текст")} ({blocks.length})
            </Button>
          ) : null}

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

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-secondary/20 p-4" data-testid="image-preview-stage">
          {state.status === "loading" ? (
            <div className="flex h-full items-center justify-center py-8" data-testid="md-preview-loading">
              <SpiralMark spin className="h-5 w-5" />
            </div>
          ) : state.status === "error" ? (
            <p className="px-2 py-4 text-sm text-danger" data-testid="md-preview-error">
              {state.code === "too_large"
                ? t("Файл слишком большой для предпросмотра.")
                : t("Не удалось открыть предпросмотр файла.")}
            </p>
          ) : (
            <div className="flex min-h-full min-w-full items-start justify-center">
              <div
                data-testid="image-zoom-canvas"
                className={cn("relative inline-block shrink-0 rounded-xl border border-border/60 bg-background shadow-xs", ZOOM_WIDTH_CLASS[zoom])}
              >
                <img
                  data-testid="image-preview-img"
                  className="block h-auto w-full rounded-xl select-none"
                  alt={fileName(path)}
                  src={state.dataUrl}
                  onError={() => setState({ status: "error", code: "unsupported" })}
                />
                {activeBbox ? (
                  <svg
                    data-testid="image-bbox-overlay"
                    viewBox="0 0 1000 1000"
                    preserveAspectRatio="none"
                    aria-label={t("Область на изображении")}
                    className="pointer-events-none absolute inset-0 h-full w-full"
                  >
                    <rect
                      ref={overlayRectRef}
                      data-testid="image-bbox-rect"
                      data-bbox={activeBbox.join(",")}
                      x={activeBbox[0] * 1000}
                      y={activeBbox[1] * 1000}
                      width={(activeBbox[2] - activeBbox[0]) * 1000}
                      height={(activeBbox[3] - activeBbox[1]) * 1000}
                      rx={6}
                      ry={6}
                      vectorEffect="non-scaling-stroke"
                      strokeWidth={2.5}
                      className="fill-brand/15 stroke-brand"
                    />
                  </svg>
                ) : null}
              </div>
            </div>
          )}
        </div>

        {showText && blocks.length > 0 ? (
          <section
            aria-label={t("Распознанный текст")}
            data-testid="image-recognized-text-panel"
            className="max-h-[40%] shrink-0 overflow-y-auto border-t border-border bg-card px-4 py-3"
          >
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
              {t("Распознанный текст")}
            </p>
            <div className="space-y-2">
              {blocks.map((block) => {
                const blockBbox = block.anchor.kind === "image" ? normalizePreviewBbox(block.anchor.bbox) : null;
                const isSelected = selectedBlockIndex === block.blockIndex;
                const ranges = effectiveQuote ? findQueryRanges(block.text, effectiveQuote) : [];
                return (
                  <button
                    key={block.blockIndex}
                    type="button"
                    data-testid="image-recognized-block"
                    data-has-bbox={String(Boolean(blockBbox))}
                    onClick={() => {
                      if (blockBbox) {
                        setSelectedBlockIndex(block.blockIndex);
                      }
                    }}
                    className={cn(
                      "block w-full rounded-xl border p-2.5 text-start text-xs leading-relaxed transition-colors",
                      blockBbox ? "cursor-pointer hover:border-brand/60 hover:bg-accent/60" : "cursor-default",
                      isSelected ? "border-brand bg-brand/5" : "border-border bg-background/70",
                    )}
                  >
                    {block.sectionPath ? (
                      <span className="mb-1 block text-[11px] font-semibold text-muted-foreground">
                        {block.sectionPath}
                      </span>
                    ) : null}
                    <span dir="auto" className="block whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">
                      {ranges.length > 0 ? <HighlightedText text={block.text} ranges={ranges} /> : block.text}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : null}
      </div>
    </aside>
  );
}
