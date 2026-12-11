"use client";

import { useState } from "react";
import { SpiralMark } from "@/components/ui/spring-logo";
import { cn } from "@/lib/utils";

const AVATAR_TONES = [
  "from-rose-500 to-red-600",
  "from-amber-500 to-orange-600",
  "from-violet-500 to-purple-600",
  "from-emerald-500 to-green-600",
  "from-cyan-500 to-teal-600",
  "from-sky-500 to-blue-600",
  "from-pink-500 to-fuchsia-600",
] as const;

const SIZE_CLASS = {
  xs: "h-4 w-4 text-[9px]",
  sm: "h-6 w-6 text-[10px]",
  md: "h-7 w-7 text-[11px]",
  lg: "h-8 w-8 text-xs",
} as const;

const MARK_SIZE_CLASS = {
  xs: "h-3 w-3",
  sm: "h-4 w-4",
  md: "h-4 w-4",
  lg: "h-5 w-5",
} as const;

const SAFE_AVATAR_URL = /^(https?:\/\/|\/(?!\/)|data:image\/(?:png|jpe?g|gif|webp);base64,)/i;

function firstChar(word: string): string {
  return Array.from(word)[0] ?? "";
}

function initialsFromEmail(raw: string): string {
  const local = raw.split("@")[0]?.trim() ?? "";
  if (!local) return "";
  const parts = local.split(/[._-]+/).filter((p) => p.length > 0);
  if (parts.length >= 2) return (firstChar(parts[0]!) + firstChar(parts[1]!)).toLocaleUpperCase();
  return firstChar(parts[0] ?? local).toLocaleUpperCase();
}

/** First and last name initials for a circular avatar (Telegram-style); falls back to e-mail if missing. */
export function avatarInitials(name?: string | null, email?: string | null): string {
  const clean = (name ?? "").trim();
  const isRawId = /^user:\d+$/.test(clean);
  if (clean && !isRawId && !clean.includes("@")) {
    const parts = clean.split(/\s+/).filter((p) => p.length > 0);
    if (parts.length >= 2) return (firstChar(parts[0]!) + firstChar(parts[1]!)).toLocaleUpperCase();
    if (parts.length === 1) return firstChar(parts[0]!).toLocaleUpperCase();
  }
  const mailSource = clean.includes("@") ? clean : (email ?? "").trim();
  if (mailSource) {
    const fromEmail = initialsFromEmail(mailSource);
    if (fromEmail) return fromEmail;
  }
  return "?";
}

/** Deterministic palette color index derived from the employee ID or name. */
export function avatarToneIndex(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % AVATAR_TONES.length;
}

export interface UserAvatarProps {
  readonly name?: string | null;
  readonly email?: string | null;
  readonly avatarUrl?: string | null;
  readonly seed?: string | null;
  readonly size?: keyof typeof SIZE_CLASS;
  readonly className?: string;
}

/** Telegram-style circular mini avatar for an employee: photo or colored circle with initials. */
export function UserAvatar({ name, email, avatarUrl, seed, size = "lg", className }: UserAvatarProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const trimmedUrl = (avatarUrl ?? "").trim();
  const safeSrc = trimmedUrl && SAFE_AVATAR_URL.test(trimmedUrl) ? trimmedUrl : null;
  const showImg = safeSrc !== null && failedUrl !== safeSrc;
  const toneKey = (seed ?? "").trim() || (email ?? "").trim() || (name ?? "").trim() || "?";
  const toneIdx = avatarToneIndex(toneKey);
  const initials = avatarInitials(name, email);

  return (
    <span
      data-testid="user-avatar"
      data-avatar-tone={toneIdx}
      aria-hidden="true"
      className={cn(
        "inline-grid shrink-0 place-items-center overflow-hidden rounded-full font-semibold tracking-tight text-white select-none",
        SIZE_CLASS[size],
        !showImg && `bg-gradient-to-br ${AVATAR_TONES[toneIdx]}`,
        className,
      )}
    >
      {showImg ? (
        <img src={safeSrc} alt="" onError={() => setFailedUrl(safeSrc)} className="h-full w-full object-cover" />
      ) : (
        initials
      )}
    </span>
  );
}

/** Circular Orchestrator avatar based on the megabrain spiral logo. */
export function OrchestratorAvatar({
  size = "lg",
  spin = false,
  className,
}: {
  readonly size?: keyof typeof SIZE_CLASS;
  readonly spin?: boolean;
  readonly className?: string;
}) {
  return (
    <span
      data-testid="orchestrator-avatar"
      aria-hidden="true"
      className={cn(
        "inline-grid shrink-0 place-items-center overflow-hidden rounded-full bg-[linear-gradient(135deg,#2a1d6e_0%,#4a2fb8_55%,#241a66_100%)] text-white ring-1 ring-white/15 select-none",
        SIZE_CLASS[size],
        className,
      )}
    >
      <SpiralMark tone="current" spin={spin} className={MARK_SIZE_CLASS[size]} />
    </span>
  );
}
