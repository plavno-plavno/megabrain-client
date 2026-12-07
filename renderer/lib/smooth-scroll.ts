"use client";

import Lenis from "lenis";
import { useEffect, useRef } from "react";

/**
 * Плавная прокрутка (Lenis) для контейнера с `overflow-y-auto`. Возвращает ref контейнера и ref Lenis
 * для программной прокрутки. При prefers-reduced-motion — обычная прокрутка.
 */
export function useSmoothScroll<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const lenis = useRef<Lenis | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const l = new Lenis({ wrapper: el, content: (el.firstElementChild as HTMLElement | null) ?? el, duration: 1.1, easing: (t) => 1 - Math.pow(1 - t, 4), smoothWheel: true });
    lenis.current = l;
    let raf = 0;
    const loop = (time: number) => {
      l.raf(time);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      l.destroy();
      lenis.current = null;
    };
  }, []);
  return { ref, lenis };
}
