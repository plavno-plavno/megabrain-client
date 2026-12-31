import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import type Lenis from "lenis";
import type { DialogItem } from "../../src/shared/dialog";
import type { VirtualFeedResult } from "./virtual-feed";

/** Keep the actual scrollport pinned through streaming, lazy rows and composer resizes.
 * A local send resumes following even after reading older messages. */
export function useFollowFeed(
  scroller: RefObject<HTMLDivElement | null>,
  lenis: RefObject<Lenis | null>,
  virtual: VirtualFeedResult,
  items: readonly DialogItem[],
  focusNonce?: number,
  thread?: { key: string; self?: string; unread: number | null; historical: boolean },
) {
  const following = useRef(true);
  const previous = useRef<{ key?: string; length: number; first?: string; focus?: number; unread: boolean } | null>(null);
  const key = thread?.key;
  const historical = thread?.historical;
  const self = thread?.self;
  const empty = !items.length;
  const unread = thread?.unread != null;

  const align = useCallback(() => {
    const el = scroller.current;
    if (!el || !following.current || el.scrollHeight - el.clientHeight - el.scrollTop <= 1) return;
    if (lenis.current) lenis.current.scrollTo("bottom", { immediate: true });
    else el.scrollTop = el.scrollHeight;
  }, [scroller, lenis]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || historical) return;
    const prev = previous.current;
    const first = items[0]?.id;
    const reset = !prev || prev.key !== key || prev.first !== first;
    const added = reset ? [] : items.slice(prev.length);
    const sent = added.some((item) => item.kind === "user" && (key == null || item.status === "sending" || (!!self && item.author?.id === self)));
    previous.current = { key, length: items.length, first, focus: focusNonce, unread };
    const prepended = key != null && prev?.key === key && prev.first && first !== prev.first && items.some(it => it.id === prev.first);
    if (reset) following.current = !prepended;
    if ((focusNonce != null && (reset || prev?.focus !== focusNonce)) || (unread && (reset || !prev?.unread))) following.current = false;
    if (sent) {
      following.current = true;
      if (virtual.virtualized) virtual.jumpToBottom();
    }
    align();
  }, [items, focusNonce, key, unread, historical, scroller, align, self, virtual.jumpToBottom, virtual.virtualized]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || historical) return;
    const onScroll = () => {
      following.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 64;
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(align);
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [scroller, align, key, empty, historical]);
}
