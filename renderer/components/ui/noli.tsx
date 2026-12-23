import { useState } from "react";
import { useT } from "@/lib/i18n";

const poses = {
  wave: { image: "cat", motion: "cat-wave", size: "w-[min(40vw,21vh,11rem)]" },
  hello: { image: "cat-hello", size: "w-[min(16vh,8rem)]" },
  nap: { image: "cat-nap", motion: "cat-nap-once", size: "w-[min(22vh,10rem)]" },
  search: { image: "cat-search", size: "w-[min(14vh,7rem)]" },
  team: { image: "cat-team", size: "w-[min(28vh,14rem)]" },
};

export function Noli({ pose, className = "" }: { pose: keyof typeof poses; className?: string }) {
  const t = useT();
  const art = poses[pose];
  const [wave, setWave] = useState(0);
  return (
    <button
      type="button"
      aria-label={t("Помахать Нолику")}
      className={`relative mx-auto block max-w-full shrink-0 select-none overflow-hidden focus-visible:outline-2 focus-visible:outline-ring ${art.size} ${className}`}
      data-noli={pose}
      onClick={() => setWave((id) => id + 1)}
    >
      <picture className={wave ? "invisible" : undefined}>
        {"motion" in art && <source media="(prefers-reduced-motion: no-preference)" srcSet={`/media/${art.motion}.webp`} />}
        <img
          src={`/media/${art.image}.webp`}
          width={pose === "team" ? 620 : 320}
          height={pose === "team" ? 413 : 320}
          className="h-auto w-full"
          alt=""
          title={t("Нолик")}
          draggable={false}
        />
      </picture>
      {/* Restart the illustrated frames on every press, even mid-wave. Keep the original pose in the layout. */}
      {wave > 0 && (
        <img
          key={wave}
          className="noli-wave absolute top-0 left-0 h-full w-[400%] max-w-none"
          src={`/media/noli-${pose === "hello" ? "wave" : pose}.webp`}
          alt=""
          draggable={false}
          onAnimationEnd={() => setWave(0)}
        />
      )}
    </button>
  );
}
