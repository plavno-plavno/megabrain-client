"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Логотип-спираль megabrain с той же подложкой, что у надписи: тёмно-фиолетовый градиент и видео волны,
 * вырезанные по форме исходного логотипа (`/media/logo-mask.png`). Раскрывается как пружина: разворот
 * с затухающими колебаниями и проявление от центра к краю (стили — globals.css, `.spring-logo`).
 * Клик повторяет раскрытие. `compact` — светлее, для маленького размера в боковой панели.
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
 * Маленькая спираль-логотип (значок помощника и индикатор загрузки). `spin` — вращение пружиной:
 * каждый оборот с разгоном и торможением. Цвет — фиолетовый градиент, `tone="current"` — цвет текста.
 */
export function SpiralMark({ spin = false, tone = "brand", className }: { spin?: boolean; tone?: "brand" | "current"; className?: string }) {
  return <span aria-hidden="true" className={cn("spiral-mark inline-block shrink-0", tone === "current" ? "bg-current" : "spiral-brand", spin && "spiral-spin", className)} />;
}
