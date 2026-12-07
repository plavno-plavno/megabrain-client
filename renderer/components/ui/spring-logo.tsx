"use client";

import { useId, useState } from "react";
import { cn } from "@/lib/utils";
import { SPRING_PATH } from "./spring-logo-path";

/**
 * Логотип-спираль megabrain. Форма — маска из исходного логотипа (`/media/logo-mask.png`), раскрытием
 * управляет вторая маска — линия вдоль спирали, прорисовываемая изнутри наружу; вся спираль при этом
 * разворачивается с затухающими колебаниями (стили — globals.css, `.spring-logo`). Клик повторяет раскрытие.
 */
export function SpringLogo({ className }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  const [run, setRun] = useState(0);
  return (
    <svg
      key={run}
      viewBox="0 0 620 620"
      role="img"
      aria-label="megabrain"
      onClick={() => setRun((n) => n + 1)}
      className={cn("spring-logo cursor-pointer overflow-visible select-none", className)}
    >
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8b6cff" />
          <stop offset="0.55" stopColor="#5b3fd1" />
          <stop offset="1" stopColor="#3b25a8" />
        </linearGradient>
        <mask id={`shape${id}`} maskUnits="userSpaceOnUse" x="0" y="0" width="620" height="620">
          <image href="/media/logo-mask.png" width="620" height="620" />
        </mask>
        <mask id={`draw${id}`} maskUnits="userSpaceOnUse" x="0" y="0" width="620" height="620">
          <path className="reveal" d={SPRING_PATH} pathLength={1} fill="none" stroke="#fff" strokeWidth={46} strokeLinecap="round" strokeLinejoin="round" />
        </mask>
      </defs>
      <g className="coil">
        <g mask={`url(#draw${id})`}>
          <rect width="620" height="620" fill={`url(#g${id})`} mask={`url(#shape${id})`} />
        </g>
      </g>
    </svg>
  );
}

/**
 * Маленькая спираль-логотип (значок помощника и индикатор загрузки). `spin` — вращение пружиной:
 * каждый оборот с разгоном и торможением. Цвет — фиолетовый градиент, `tone="current"` — цвет текста.
 */
export function SpiralMark({ spin = false, tone = "brand", className }: { spin?: boolean; tone?: "brand" | "current"; className?: string }) {
  return <span aria-hidden="true" className={cn("spiral-mark inline-block shrink-0", tone === "current" ? "bg-current" : "spiral-brand", spin && "spiral-spin", className)} />;
}
