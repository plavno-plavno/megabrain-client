"use client";

import Lenis from "lenis";
import { useEffect, useRef } from "react";

const VELOCITY_EPSILON = 0.01;
const POSITION_EPSILON = 0.5;

function isLenisActive(l: Lenis): boolean {
  const velocity = typeof l.velocity === "number" ? Math.abs(l.velocity) : 0;
  const target = typeof l.targetScroll === "number" ? l.targetScroll : 0;
  const animated = typeof l.animatedScroll === "number" ? l.animatedScroll : 0;
  if (Math.abs(target - animated) >= POSITION_EPSILON) return true;
  if (velocity >= VELOCITY_EPSILON) return true;
  return Boolean(l.isScrolling);
}

/**
 * Smooth scrolling (Lenis) for an `overflow-y-auto` container. Returns the container ref and Lenis ref
 * for programmatic scrolling. Runs `requestAnimationFrame` strictly on demand during active scrolling
 * and stops once motion settles (`|velocity| < 0.01` and target reached) or when the document is hidden.
 * Falls back to native scrolling when `prefers-reduced-motion: reduce` is enabled.
 */
export function useSmoothScroll<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const lenis = useRef<Lenis | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const l = new Lenis({
      wrapper: el,
      // Chat rows can grow before Lenis' debounced dimension cache updates.
      naiveDimensions: true,
      content: (el.firstElementChild as HTMLElement | null) ?? el,
      duration: 1.1,
      easing: (t) => 1 - Math.pow(1 - t, 4),
      smoothWheel: true,
    });
    lenis.current = l;

    let raf = 0;
    let running = false;
    let destroyed = false;

    const stop = () => {
      if (raf !== 0) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      running = false;
      l.time = 0;
    };

    const loop = (time: number) => {
      raf = 0;
      if (destroyed || document.hidden) {
        stop();
        return;
      }
      l.raf(time);
      if (isLenisActive(l)) {
        raf = requestAnimationFrame(loop);
      } else {
        stop();
      }
    };

    const start = () => {
      if (destroyed || running || document.hidden) return;
      running = true;
      raf = requestAnimationFrame(loop);
    };

    const origScrollTo = l.scrollTo.bind(l);
    l.scrollTo = ((...args: Parameters<Lenis["scrollTo"]>) => {
      origScrollTo(...args);
      start();
    }) as Lenis["scrollTo"];

    const onVisibilityChange = () => {
      if (document.hidden) {
        stop();
      } else if (isLenisActive(l)) {
        start();
      }
    };

    const unsubscribeScroll = l.on("scroll", () => {
      if (isLenisActive(l)) start();
    });
    el.addEventListener("wheel", start, { passive: true });
    el.addEventListener("touchmove", start, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      destroyed = true;
      stop();
      el.removeEventListener("wheel", start);
      el.removeEventListener("touchmove", start);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsubscribeScroll();
      l.destroy();
      lenis.current = null;
    };
  }, []);
  return { ref, lenis };
}
