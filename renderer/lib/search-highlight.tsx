"use client";

import { Fragment } from "react";
import type { SearchHighlightRange } from "../../src/shared/search";

export interface HighlightSegment {
  readonly text: string;
  readonly matched: boolean;
}

/**
 * Safely splits `text` according to server highlight ranges `[start, end)`.
 * Clamps out-of-bounds indices, drops empty/inverted ranges, and merges overlapping/adjacent ranges.
 * Never interprets HTML.
 */
export function splitHighlights(text: string, ranges: readonly SearchHighlightRange[]): readonly HighlightSegment[] {
  if (!text) return [];
  if (!ranges.length) return [{ text, matched: false }];

  const clamped: { start: number; end: number }[] = [];
  for (const r of ranges) {
    if (!Number.isFinite(r.start) || !Number.isFinite(r.end)) continue;
    const start = Math.max(0, Math.min(text.length, Math.trunc(r.start)));
    const end = Math.max(0, Math.min(text.length, Math.trunc(r.end)));
    if (start < end) clamped.push({ start, end });
  }
  if (clamped.length === 0) return [{ text, matched: false }];

  clamped.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: { start: number; end: number }[] = [];
  for (const curr of clamped) {
    const prev = merged[merged.length - 1];
    if (prev && curr.start <= prev.end) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push({ start: curr.start, end: curr.end });
    }
  }

  const out: HighlightSegment[] = [];
  let pos = 0;
  for (const r of merged) {
    if (r.start > pos) out.push({ text: text.slice(pos, r.start), matched: false });
    out.push({ text: text.slice(r.start, r.end), matched: true });
    pos = r.end;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), matched: false });
  return out;
}

/** Pre-splits a highlight query into unique lowercase terms once per query change. */
export function splitQueryTerms(query: string): readonly string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  return Array.from(new Set([lower, ...lower.split(/\s+/).filter((w) => w.length >= 2)]));
}

/** Finds case-insensitive plain-text match ranges for pre-split lowercase terms in `text`. */
export function findQueryRangesFromTerms(text: string, terms: readonly string[]): SearchHighlightRange[] {
  if (!text || terms.length === 0) return [];
  const lowerText = text.toLowerCase();
  const ranges: SearchHighlightRange[] = [];
  for (const term of terms) {
    let from = 0;
    while (from < lowerText.length && ranges.length < 200) {
      const idx = lowerText.indexOf(term, from);
      if (idx === -1) break;
      ranges.push({ start: idx, end: idx + term.length });
      from = idx + term.length;
    }
  }
  return ranges;
}

/**
 * Finds case-insensitive plain-text match ranges for `query` (or its whitespace-separated tokens) in `text`.
 * Pure string search with no regex construction from user input.
 */
export function findQueryRanges(text: string, query: string): SearchHighlightRange[] {
  if (!text) return [];
  return findQueryRangesFromTerms(text, splitQueryTerms(query));
}

/** Safe React text highlighting using `<mark>` spans without `dangerouslySetInnerHTML`. */
export function HighlightedText({
  text,
  ranges,
  markClassName,
}: {
  text: string;
  ranges: readonly SearchHighlightRange[];
  markClassName?: string;
}) {
  const segments = splitHighlights(text, ranges);
  return (
    <>
      {segments.map((seg, i) =>
        seg.matched ? (
          <mark
            key={i}
            data-search-match="true"
            className={markClassName ?? "rounded-sm bg-amber-400/35 px-0.5 text-inherit dark:bg-amber-300/30"}
          >
            {seg.text}
          </mark>
        ) : (
          <Fragment key={i}>{seg.text}</Fragment>
        ),
      )}
    </>
  );
}
