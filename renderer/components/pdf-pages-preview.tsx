"use client";
import { ShareButton } from "./file-sharing";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, ExternalLink, FileText, X } from "lucide-react";
import type { ContextBlocksResponse, ContextLevel, PreviewAnchor } from "../../src/shared/context";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { findQueryRanges, HighlightedText } from "@/lib/search-highlight";
import { fileName } from "@/lib/utils";
import { ContextMetaBadges } from "@/components/context-meta-badges";
import { usePagePreviewOccluded } from "@/components/page-preview-occlusion";
import { Button } from "@/components/ui/button";
import { SpiralMark } from "@/components/ui/spring-logo";

type BlocksState =
  | { status: "loading" }
  | { status: "ready"; data: ContextBlocksResponse }
  | { status: "error"; code: string };

interface PageEntry {
  readonly page: number;
  readonly text: string;
  readonly fromScan: boolean;
}

function groupBlocksByPage(data: ContextBlocksResponse): { pages: PageEntry[]; totalPages: number } {
  const byPage = new Map<number, string[]>();
  const scannedPages = new Set<number>();
  const nativePages = new Set<number>();
  let maxPage = data.totalPages ?? 0;
  for (const b of data.blocks) {
    const p = b.anchor.kind === "pdf" ? b.anchor.page : b.anchor.kind === "image" && b.anchor.page ? b.anchor.page : 1;
    if (p > maxPage) maxPage = p;
    if (b.anchor.kind === "image") scannedPages.add(p);
    else if (b.anchor.kind === "pdf" && b.text.trim().length > 0) nativePages.add(p);
    const list = byPage.get(p);
    if (list) list.push(b.text);
    else byPage.set(p, [b.text]);
  }
  const totalPages = Math.max(1, maxPage, byPage.size);
  const pages: PageEntry[] = [];
  for (let p = 1; p <= totalPages; p += 1) {
    pages.push({
      page: p,
      text: (byPage.get(p) ?? []).join("\n\n").trim(),
      fromScan: scannedPages.has(p) && !nativePages.has(p),
    });
  }
  return { pages, totalPages };
}

function pageFromAnchor(anchor: PreviewAnchor | undefined): number {
  if (!anchor) return 1;
  if (anchor.kind === "pdf") return Math.max(1, anchor.page);
  if (anchor.kind === "image" && anchor.page) return Math.max(1, anchor.page);
  return 1;
}

function quoteFromAnchor(anchor: PreviewAnchor | undefined): string | undefined {
  if (!anchor) return undefined;
  if (anchor.kind === "pdf" || anchor.kind === "doc" || anchor.kind === "code" || anchor.kind === "image") {
    return anchor.quote;
  }
  return undefined;
}

/**
 * Per-page inline PDF preview inside the 60% right-hand split pane (`w-[60%]`, no modals/popups).
 * Loads structured page blocks via `space.readBlocks` without disk caching or CSP weakening (`worker-src 'none'`, `frame-src 'none'`).
 */
export function PdfPagesPreviewPane({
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
  const contentRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<BlocksState>({ status: "loading" });
  const initialPage = pageFromAnchor(anchor);
  const [currentPage, setCurrentPage] = useState<number>(initialPage);
  const [pageInput, setPageInput] = useState<string>(String(initialPage));

  const effectiveQuote = (quoteFromAnchor(anchor) ?? highlightQuery ?? "").trim();

  // Sync page when anchor changes (e.g., clicking a second citation in the same PDF).
  useEffect(() => {
    const next = pageFromAnchor(anchor);
    setCurrentPage(next);
    setPageInput(String(next));
  }, [anchor, path, spaceId]);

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
    const hasOpts = Boolean(sourceScope || versionId || threadId || conversationId);
    const req = hasOpts
      ? api()?.readSpaceBlocks?.(path, spaceId, {
          ...(sourceScope ? { sourceScope } : {}),
          ...(versionId ? { versionId } : {}),
          ...(threadId ? { threadId } : {}),
          ...(conversationId ? { conversationId } : {}),
        })
      : api()?.readSpaceBlocks?.(path, spaceId);
    if (!req) {
      setState({ status: "error", code: "unavailable" });
      return undefined;
    }
    void req.then(
      (res) => {
        if (cancelled) return;
        if (res.ok) {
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

  const { pages, totalPages } = useMemo(() => {
    if (state.status !== "ready") return { pages: [] as PageEntry[], totalPages: 1 };
    return groupBlocksByPage(state.data);
  }, [state]);

  const clampedPage = Math.min(Math.max(1, currentPage), totalPages);
  const activePageEntry = pages[clampedPage - 1];

  useEffect(() => {
    setPageInput(String(clampedPage));
  }, [clampedPage]);

  useEffect(() => {
    if (state.status !== "ready" || !effectiveQuote) return;
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (cb: () => void) => setTimeout(cb, 0);
    raf(() => {
      const firstMark = contentRef.current?.querySelector<HTMLElement>('mark[data-search-match="true"]');
      firstMark?.scrollIntoView?.({ block: "center" });
    });
  }, [state, clampedPage, effectiveQuote]);

  const goToPage = (next: number) => {
    const clamped = Math.min(Math.max(1, Math.trunc(next)), totalPages);
    setCurrentPage(clamped);
    setPageInput(String(clamped));
  };

  const commitPageInput = () => {
    const parsed = Number.parseInt(pageInput, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      goToPage(parsed);
    } else {
      setPageInput(String(clampedPage));
    }
  };

  const pageText = activePageEntry?.text ?? "";
  const highlightRanges = useMemo(
    () => (effectiveQuote && pageText ? findQueryRanges(pageText, effectiveQuote) : []),
    [effectiveQuote, pageText],
  );

  return (
    <aside
      aria-label={fileName(path)}
      data-testid="file-preview-pane"
      data-preview-kind="pdf"
      data-pdf-page={String(clampedPage)}
      data-pdf-total-pages={String(totalPages)}
      className="flex h-full min-h-0 w-[60%] min-w-0 shrink-0 flex-col border-s border-border bg-card"
    >
      <div className="flex max-h-[45%] shrink-0 flex-wrap items-center justify-between gap-2 overflow-y-auto border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex flex-wrap items-center gap-2">
            <FileText className="h-4 w-4 shrink-0 text-brand" />
            <h2 className="truncate text-sm font-semibold tracking-tight" data-testid="md-preview-title">
              {fileName(path)}
            </h2>
            <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 font-mono text-[11px] text-muted-foreground" data-testid="editor-language">
              PDF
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
            {activePageEntry?.fromScan ? (
              <span
                data-testid="pdf-scanned-badge"
                className="shrink-0 rounded-full border border-brand/30 bg-brand/10 px-2 py-0.5 text-[11px] font-medium text-brand"
              >
                {t("Распознано со скана")}
              </span>
            ) : null}
          </div>
          <p className="truncate text-xs text-muted-foreground" title={path} data-testid="md-preview-path">
            {path}
          </p>
        </div>

        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5">
          {state.status === "ready" ? (
            <div className="flex items-center gap-1 rounded-xl border border-border bg-background px-1.5 py-0.5 text-xs" data-testid="pdf-page-nav">
              <button
                type="button"
                disabled={clampedPage <= 1}
                onClick={() => goToPage(clampedPage - 1)}
                data-testid="pdf-page-prev"
                title={t("Предыдущая страница")}
                aria-label={t("Предыдущая страница")}
                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5 rtl:-scale-x-100" />
              </button>
              <input
                type="text"
                inputMode="numeric"
                value={pageInput}
                onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ""))}
                onBlur={commitPageInput}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitPageInput();
                  }
                }}
                aria-label={t("Номер страницы")}
                data-testid="pdf-page-input"
                className="h-6 w-10 rounded border border-input bg-card px-1 text-center font-mono text-xs tabular-nums outline-none focus:border-foreground/50"
              />
              <span className="px-1 text-muted-foreground tabular-nums" data-testid="pdf-page-indicator">
                {t("Стр. {page} / {total}", { page: clampedPage, total: totalPages })}
              </span>
              <button
                type="button"
                disabled={clampedPage >= totalPages}
                onClick={() => goToPage(clampedPage + 1)}
                data-testid="pdf-page-next"
                title={t("Следующая страница")}
                aria-label={t("Следующая страница")}
                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5 rtl:-scale-x-100" />
              </button>
            </div>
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

      <div ref={contentRef} className="min-h-0 flex-1 overflow-y-auto px-6 py-5" data-testid="pdf-pages-content">
        {state.status === "loading" ? (
          <div className="flex justify-center py-8" data-testid="md-preview-loading">
            <SpiralMark spin className="h-5 w-5" />
          </div>
        ) : state.status === "error" ? (
          <p className="text-sm text-danger" data-testid="md-preview-error">
            {state.code === "too_large"
              ? t("Файл слишком большой для предпросмотра.")
              : t("Не удалось загрузить страницы документа.")}
          </p>
        ) : !pageText ? (
          <p className="text-sm text-muted-foreground" data-testid="pdf-page-empty">
            {t("На этой странице нет распознанного текста.")}
          </p>
        ) : (
          <article
            dir="auto"
            data-testid="pdf-page-text"
            data-page={String(clampedPage)}
            className="mx-auto max-w-3xl rounded-2xl border border-border bg-background/80 p-6 font-sans text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] shadow-xs"
          >
            {highlightRanges.length > 0 ? <HighlightedText text={pageText} ranges={highlightRanges} /> : pageText}
          </article>
        )}
      </div>
    </aside>
  );
}
