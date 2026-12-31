"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";

export const CHAT_VIRTUALIZE_THRESHOLD = 50;
const DEFAULT_ITEM_HEIGHT_PX = 120;
const DEFAULT_VIEWPORT_HEIGHT_PX = 600;
const FEED_OVERSCAN = 6;
const MAX_MOUNTED_WINDOW = 56;

export interface VirtualFeedResult {
  readonly virtualized: boolean;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly topSpacerPx: number;
  readonly bottomSpacerPx: number;
  readonly totalHeightPx: number;
  readonly measureItem: (key: string, height: number) => void;
  readonly jumpToBottom: () => void;
}

function lowerBound(offsets: readonly number[], value: number): number {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((offsets[mid + 1] ?? 0) <= value) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * CSP-safe dynamic-height chat feed virtualizer with measured height cache (`Map<string, number>`).
 * Activates strictly when `itemKeys.length > CHAT_VIRTUALIZE_THRESHOLD` (50 items), keeping at most
 * ~20–56 feed items mounted while preserving bottom auto-scroll, unread divider anchoring, and
 * search/citation focus jumps.
 */
export function useVirtualFeed({
  scrollerRef,
  itemKeys,
  focusIndex,
  focusNonce,
  initialAnchorIndex,
  resetKey,
}: {
  readonly scrollerRef: RefObject<HTMLDivElement | null>;
  readonly itemKeys: readonly string[];
  readonly focusIndex: number | null;
  readonly focusNonce?: number | null;
  readonly initialAnchorIndex?: number | null;
  readonly resetKey?: string;
}): VirtualFeedResult {
  const virtualized = itemKeys.length > CHAT_VIRTUALIZE_THRESHOLD;
  const heightsRef = useRef<Map<string, number>>(new Map());
  const [measureVersion, setMeasureVersion] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(DEFAULT_VIEWPORT_HEIGHT_PX);
  const [scrollTop, setScrollTop] = useState(0);
  const [pinnedToBottom, setPinnedToBottom] = useState(true);
  const lastFocusNonceRef = useRef<number | null>(null);
  const appliedInitialAnchorRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  // Reset scroll/pin state when switching threads/streams.
  useEffect(() => {
    heightsRef.current.clear();
    setPinnedToBottom(true);
    setScrollTop(0);
    lastFocusNonceRef.current = null;
    appliedInitialAnchorRef.current = false;
  }, [resetKey]);

  const measureItem = useCallback((key: string, height: number) => {
    const rounded = Math.max(24, Math.round(height));
    const prev = heightsRef.current.get(key);
    if (prev !== undefined && Math.abs(prev - rounded) < 2) return;
    heightsRef.current.set(key, rounded);
    setMeasureVersion((v) => v + 1);
  }, []);

  const { offsets, totalHeightPx } = useMemo(() => {
    void measureVersion;
    const n = itemKeys.length;
    const arr = new Array<number>(n + 1);
    arr[0] = 0;
    const heights = heightsRef.current;
    for (let i = 0; i < n; i += 1) {
      arr[i + 1] = arr[i]! + (heights.get(itemKeys[i]!) ?? DEFAULT_ITEM_HEIGHT_PX);
    }
    return { offsets: arr, totalHeightPx: arr[n]! };
  }, [itemKeys, measureVersion]);

  // Keep the same first visible row when a history page is inserted above the viewport.
  const previous = useRef<{ resetKey?: string; first?: string }>({});
  useLayoutEffect(() => {
    const prev = previous.current;
    previous.current = { resetKey, first: itemKeys[0] };
    if (!virtualized || !prev.first || prev.resetKey !== resetKey || prev.first === itemKeys[0]) return;
    const index = itemKeys.indexOf(prev.first);
    const el = scrollerRef.current;
    if (!el || index <= 0) return;
    const top = el.scrollTop + (offsets[index] ?? 0);
    appliedInitialAnchorRef.current = true;
    setPinnedToBottom(false);
    setScrollTop(top);
    el.scrollTop = top;
  }, [virtualized, itemKeys, offsets, resetKey, scrollerRef]);

  // Track viewport height and scroll position on the scroller element.
  useEffect(() => {
    if (!virtualized) return;
    const el = scrollerRef.current;
    if (!el) return;

    const syncViewport = () => {
      const h = el.clientHeight;
      setViewportHeight(h > 0 ? h : DEFAULT_VIEWPORT_HEIGHT_PX);
    };
    syncViewport();

    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(syncViewport);
      ro.observe(el);
    }

    const onScroll = () => {
      if (typeof requestAnimationFrame !== "function") {
        const nextTop = el.scrollTop;
        setScrollTop(nextTop);
        if (el.scrollHeight > el.clientHeight) {
          const gap = el.scrollHeight - nextTop - el.clientHeight;
          setPinnedToBottom(gap <= 64);
        }
        return;
      }
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const curr = scrollerRef.current;
        if (!curr) return;
        const nextTop = curr.scrollTop;
        setScrollTop(nextTop);
        if (curr.scrollHeight > curr.clientHeight) {
          const gap = curr.scrollHeight - nextTop - curr.clientHeight;
          setPinnedToBottom(gap <= 64);
        }
      });
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      ro?.disconnect();
      if (rafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [scrollerRef, virtualized]);

  // Focus jump (search / message citation): immediately move window to include `focusIndex`.
  useEffect(() => {
    if (!virtualized || focusIndex === null || focusIndex < 0 || focusIndex >= itemKeys.length) return;
    const nonce = focusNonce ?? focusIndex;
    if (lastFocusNonceRef.current === nonce) return;
    lastFocusNonceRef.current = nonce;
    const itemTop = offsets[focusIndex] ?? 0;
    const targetTop = Math.max(0, itemTop - Math.floor(viewportHeight / 2));
    setPinnedToBottom(false);
    setScrollTop(targetTop);
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = targetTop;
    }
  }, [focusIndex, focusNonce, itemKeys.length, offsets, scrollerRef, viewportHeight, virtualized]);

  // Initial unread divider anchor when opening a thread with unread messages.
  useEffect(() => {
    if (
      !virtualized ||
      appliedInitialAnchorRef.current ||
      focusIndex !== null ||
      initialAnchorIndex === null ||
      initialAnchorIndex === undefined ||
      initialAnchorIndex < 0 ||
      initialAnchorIndex >= itemKeys.length
    ) {
      return;
    }
    appliedInitialAnchorRef.current = true;
    const itemTop = offsets[initialAnchorIndex] ?? 0;
    const targetTop = Math.max(0, itemTop - Math.floor(viewportHeight / 2));
    setPinnedToBottom(false);
    setScrollTop(targetTop);
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = targetTop;
    }
  }, [focusIndex, initialAnchorIndex, itemKeys.length, offsets, scrollerRef, viewportHeight, virtualized]);

  const jumpToBottom = useCallback(() => {
    setPinnedToBottom(true);
    const targetTop = Math.max(0, totalHeightPx - viewportHeight);
    setScrollTop(targetTop);
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = scrollerRef.current.scrollHeight || targetTop;
    }
  }, [scrollerRef, totalHeightPx, viewportHeight]);

  if (!virtualized) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: itemKeys.length,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx,
      measureItem,
      jumpToBottom,
    };
  }

  const effectiveTop = pinnedToBottom ? Math.max(0, totalHeightPx - viewportHeight) : Math.max(0, scrollTop);
  const firstVisible = lowerBound(offsets, effectiveTop);
  const lastVisible = lowerBound(offsets, effectiveTop + viewportHeight);
  let startIndex = Math.max(0, firstVisible - FEED_OVERSCAN);
  let endIndex = Math.min(itemKeys.length, lastVisible + 1 + FEED_OVERSCAN);

  // Guarantee mounted window never exceeds MAX_MOUNTED_WINDOW even on extreme viewport/row ratios.
  if (endIndex - startIndex > MAX_MOUNTED_WINDOW) {
    if (pinnedToBottom) {
      startIndex = Math.max(0, endIndex - MAX_MOUNTED_WINDOW);
    } else {
      endIndex = Math.min(itemKeys.length, startIndex + MAX_MOUNTED_WINDOW);
    }
  }

  // Ensure focused item is always inside the mounted slice when active.
  if (focusIndex !== null && focusIndex >= 0 && focusIndex < itemKeys.length && lastFocusNonceRef.current !== (focusNonce ?? focusIndex)) {
    if (focusIndex < startIndex || focusIndex >= endIndex) {
      const half = Math.floor(MAX_MOUNTED_WINDOW / 4);
      startIndex = Math.max(0, focusIndex - half);
      endIndex = Math.min(itemKeys.length, focusIndex + half + 1);
    }
  }

  const topSpacerPx = offsets[startIndex] ?? 0;
  const bottomSpacerPx = Math.max(0, totalHeightPx - (offsets[endIndex] ?? totalHeightPx));

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx,
    measureItem,
    jumpToBottom,
  };
}

/** Measures a mounted feed item height via ResizeObserver without introducing any inline styles. */
export const VirtualFeedItem = memo(function VirtualFeedItem({
  itemKey,
  onMeasure,
  children,
}: {
  readonly itemKey: string;
  readonly onMeasure: (key: string, height: number) => void;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const h = el.offsetHeight;
      if (h > 0) onMeasure(itemKey, h);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [itemKey, onMeasure]);

  return (
    <div ref={ref} data-virtual-feed-item={itemKey}>
      {children}
    </div>
  );
});
