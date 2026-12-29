"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Manages background brand `<video>` playback for full-size login branding:
 * omits `<video>` entirely when disabled (`compact`) or under `prefers-reduced-motion: reduce`,
 * and pauses/resumes via `visibilitychange` + `IntersectionObserver` to eliminate idle GPU decoding.
 */
export function useManagedBrandVideo(enabled: boolean) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReducedMotion(mq.matches);
    onChange();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }
    return undefined;
  }, []);

  const shouldRenderVideo = enabled && !reducedMotion;

  useEffect(() => {
    if (!shouldRenderVideo) return;
    const video = videoRef.current;
    if (!video) return;

    let inView = true;
    const syncPlayback = () => {
      if (document.hidden || !inView) {
        video.pause();
      } else {
        const res = video.play();
        if (res && typeof res.catch === "function") res.catch(() => undefined);
      }
    };

    document.addEventListener("visibilitychange", syncPlayback);
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver(
        (entries) => {
          inView = entries.some((entry) => entry.isIntersecting);
          syncPlayback();
        },
        { threshold: 0.01 },
      );
      observer.observe(video);
    }
    syncPlayback();

    return () => {
      document.removeEventListener("visibilitychange", syncPlayback);
      observer?.disconnect();
    };
  }, [shouldRenderVideo]);

  return { videoRef, shouldRenderVideo };
}

/**
 * Spiral Meridian0 logo with the same backdrop as the wordmark: dark purple gradient and (on the full
 * login screen) wave video clipped to the original logo mask (`/media/logo-mask.png`). Reveals with a
 * spring animation (styles in globals.css, `.spring-logo`). Clicking replays the reveal.
 * `compact` uses a static multi-layered CSS gradient with zero `<video>` decoder overhead.
 */
export function SpringLogo({ className, compact = false }: { className?: string; compact?: boolean }) {
  const [run, setRun] = useState(0);
  const { videoRef, shouldRenderVideo } = useManagedBrandVideo(!compact);
  return (
    <span
      key={run}
      role="img"
      aria-label="Meridian0"
      onClick={() => setRun((n) => n + 1)}
      className={cn("spring-logo relative isolate inline-block shrink-0 cursor-pointer select-none", className)}
    >
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-0",
          compact
            ? "brand-wave-static-compact"
            : shouldRenderVideo
              ? "bg-[linear-gradient(90deg,#1c1450_0%,#24145a_50%,#171246_100%)]"
              : "brand-wave-static",
        )}
      />
      {shouldRenderVideo ? (
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full object-cover mix-blend-screen brightness-[1.2] contrast-[1.1]"
          src="/media/login-wave.mp4"
          autoPlay
          muted
          loop
          playsInline
          aria-hidden="true"
        />
      ) : null}
    </span>
  );
}

/**
 * Small spiral logo (assistant icon and loading indicator). `spin` enables spring rotation:
 * each turn accelerates and decelerates. Colored with a purple gradient, or current text color with `tone="current"`.
 */
export function SpiralMark({ spin = false, tone = "brand", className }: { spin?: boolean; tone?: "brand" | "current"; className?: string }) {
  return <span aria-hidden="true" className={cn("spiral-mark inline-block shrink-0", tone === "current" ? "bg-current" : "spiral-brand", spin && "spiral-spin", className)} />;
}
