"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

interface OcclusionContextValue {
  readonly occluded: boolean;
  readonly acquire: (token: symbol) => void;
  readonly release: (token: symbol) => void;
}

const PagePreviewOcclusionContext = createContext<OcclusionContextValue | null>(null);

const OCCLUDE_SELECTOR = '[role="dialog"][aria-modal="true"], [data-page-preview-occlude="true"]';

function hasOccludingDomOverlay(): boolean {
  if (typeof document === "undefined" || !document.body) return false;
  return document.body.querySelector(OCCLUDE_SELECTOR) !== null;
}

/**
 * Tracks full-screen modal overlays in the app so the native Electron `WebContentsView`
 * (which always paints above DOM) hides immediately while any modal is visible.
 */
export function PagePreviewOcclusionProvider({ children }: { children: ReactNode }) {
  const tokensRef = useRef(new Set<symbol>());
  const [tokenCount, setTokenCount] = useState(0);

  const acquire = useCallback((token: symbol) => {
    if (!tokensRef.current.has(token)) {
      tokensRef.current.add(token);
      setTokenCount(tokensRef.current.size);
    }
  }, []);

  const release = useCallback((token: symbol) => {
    if (tokensRef.current.delete(token)) {
      setTokenCount(tokensRef.current.size);
    }
  }, []);

  const value = useMemo<OcclusionContextValue>(
    () => ({ occluded: tokenCount > 0, acquire, release }),
    [acquire, release, tokenCount],
  );

  return <PagePreviewOcclusionContext.Provider value={value}>{children}</PagePreviewOcclusionContext.Provider>;
}

/** Marks the active HTML preview as occluded while a modal component is open. */
export function usePagePreviewOcclude(active: boolean): void {
  const ctx = useContext(PagePreviewOcclusionContext);
  const tokenRef = useRef<symbol | null>(null);
  if (tokenRef.current === null) tokenRef.current = Symbol("page-preview-occlude");

  useEffect(() => {
    if (!ctx) return;
    const token = tokenRef.current!;
    if (active) {
      ctx.acquire(token);
      return () => ctx.release(token);
    }
    ctx.release(token);
    return undefined;
  }, [active, ctx]);
}

/**
 * Returns true whenever either `PagePreviewOcclusionContext` reports an open modal
 * OR the safety-net `MutationObserver` sees `[role="dialog"][aria-modal="true"]` / `[data-page-preview-occlude="true"]`.
 */
export function usePagePreviewOccluded(): boolean {
  const ctx = useContext(PagePreviewOcclusionContext);
  const [domOccluded, setDomOccluded] = useState<boolean>(() => hasOccludingDomOverlay());

  useEffect(() => {
    if (typeof document === "undefined" || !document.body) return;
    const check = () => setDomOccluded(hasOccludingDomOverlay());
    check();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["role", "aria-modal", "data-page-preview-occlude"],
    });
    return () => observer.disconnect();
  }, []);

  return Boolean(ctx?.occluded) || domOccluded;
}
