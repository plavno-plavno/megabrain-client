"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Spiral megabrain logo with the same backdrop as the wordmark: dark purple gradient and wave video
 * clipped to the original logo mask (`/media/logo-mask.png`). Reveals with a spring animation: uncoiling
 * with damped oscillation and expanding from center to edge (styles in globals.css, `.spring-logo`).
 * Clicking replays the reveal. `compact` uses a lighter treatment for the small sidebar size.
 */
export function SpringLogo({ className, compact = false }: { className?: string; compact?: boolean }) {
  const [run, setRun] = useState(0);
  return (
    <span key={run} role="img" aria-label="megabrain" onClick={() => setRun((n) => n + 1)} className={cn("spring-logo relative isolate inline-block shrink-0 cursor-pointer select-none", className)}>
      <span aria-hidden="true" className={cn("absolute inset-0", compact ? "bg-[linear-gradient(90deg,#2a1d6e_0%,#34207a_50%,#241a66_100%)]" : "bg-[linear-gradient(90deg,#1c1450_0%,#24145a_50%,#171246_100%)]")} />
      <video
        className={cn("absolute inset-0 h-full w-full object-cover mix-blend-screen", compact ? "brightness-[1.4] contrast-[1.1]" : "brightness-[1.2] contrast-[1.1]")}
        src="/media/login-wave.mp4"
        autoPlay
        muted
        loop
        playsInline
        aria-hidden="true"
      />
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
