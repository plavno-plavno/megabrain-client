"use client";

import { useRef } from "react";
import clientPackage from "../../../package.json";
import { cn } from "@/lib/utils";
import { useManagedBrandVideo } from "./spring-logo";

/**
 * Large "Meridian0" wordmark revealing a wave video through the letters. The wordmark layer uses
 * a black background and white letters with multiply blend over video: black stays black, video shows through.
 */
export function VideoWordmark({ compact = false }: { compact?: boolean }) {
  const Tag = compact ? "span" : "h1";
  const busy = useRef(false);
  const { videoRef, shouldRenderVideo } = useManagedBrandVideo(!compact);
  // Reassemble on click: letter animations play in reverse (letters scatter), then forward again, faster than the first time.
  const reassemble = async (e: React.MouseEvent<HTMLElement>) => {
    if (busy.current) return;
    const anims = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(".fly-letter")).flatMap((el) => el.getAnimations());
    if (anims.length === 0) return;
    busy.current = true;
    try {
      // Reassembly is 40% faster than the initial reveal.
      const speed = 1.4;
      for (const a of anims) {
        a.playbackRate = -speed;
        a.play();
      }
      await Promise.all(anims.map((a) => a.finished));
      for (const a of anims) {
        a.playbackRate = speed;
        a.play();
      }
      await Promise.all(anims.map((a) => a.finished));
    } catch {
      // animation was cancelled (screen changed) — do nothing
    } finally {
      busy.current = false;
    }
  };
  return (
    <Tag
      className={cn("wordmark relative isolate overflow-hidden select-none", compact ? "inline-block min-w-0" : "w-fit shrink-0 cursor-pointer")}
      dir="ltr"
      role={compact ? "img" : undefined}
      aria-label="Meridian0"
      onClick={compact ? undefined : (e) => void reassemble(e)}
      data-testid={compact ? undefined : "wordmark"}
    >
      {/* Persistent backing: static gradient in compact/reduced-motion mode or behind full-size login video. */}
      <span
        aria-hidden="true"
        className={cn(
          "absolute inset-0",
          compact
            ? "brand-wave-static-compact"
            : shouldRenderVideo
              ? "bg-[linear-gradient(90deg,#785ae8_0%,#6945da_50%,#8c71fa_100%)]"
              : "brand-wave-static",
        )}
      />
      {shouldRenderVideo ? (
        <video
          ref={videoRef}
          className="absolute inset-0 h-full w-full scale-110 object-cover mix-blend-screen brightness-[1.2] contrast-[1.1]"
          src="/media/login-wave.mp4"
          autoPlay
          muted
          loop
          playsInline
          aria-hidden="true"
        />
      ) : null}
      <span
        aria-hidden="true"
        className={cn(
          "relative block whitespace-nowrap font-black text-white mix-blend-multiply",
          compact
            ? "bg-black px-0.5 pb-[0.12em] text-[1.4rem] leading-[1.05] tracking-[-0.04em]"
            : "bg-black px-[0.06em] pt-[0.05em] pb-[0.22em] text-center text-[min(12.5vw,18vh,9.5rem)] leading-[1] tracking-[-0.045em]",
        )}
      >
        {compact
          ? "Meridian"
          : Array.from("Meridian").map((ch, i) => (
              <span key={i} className="fly-letter">
                {ch}
              </span>
            ))}
        <span className={cn("wordmark-zero", !compact && "fly-letter")}>
          <span className="spring-logo block size-full bg-current" />
        </span>
      </span>
    </Tag>
  );
}

// Use the version built into this renderer. A signed update can run on an older Electron installer.
export function ClientVersion({ compact = false }: { compact?: boolean }) {
  return (
    <span
      data-testid="client-version"
      dir="ltr"
      title={`Meridian v${clientPackage.version}`}
      className={cn(
        "shrink-0 select-text whitespace-nowrap rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium tabular-nums text-muted-foreground",
        compact && "bg-transparent px-0 text-[11px]",
      )}
    >
      v{clientPackage.version}
    </span>
  );
}
