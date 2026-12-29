"use client";

import { memo } from "react";

const BIT_STEPS: readonly { readonly px: number; readonly cls: string }[] = [
  { px: 4096, cls: "vh-4096" },
  { px: 2048, cls: "vh-2048" },
  { px: 1024, cls: "vh-1024" },
  { px: 512, cls: "vh-512" },
  { px: 256, cls: "vh-256" },
  { px: 128, cls: "vh-128" },
  { px: 64, cls: "vh-64" },
  { px: 32, cls: "vh-32" },
  { px: 16, cls: "vh-16" },
  { px: 8, cls: "vh-8" },
  { px: 4, cls: "vh-4" },
  { px: 2, cls: "vh-2" },
  { px: 1, cls: "vh-1" },
];

const MAX_STEP_PX = 8192;

/**
 * Decomposes any non-negative pixel height into static `.vh-*` CSS classes (powers of two)
 * so virtualized containers maintain exact scroll height with ZERO inline `style="..."` attributes
 * under strict CSP (`style-src 'self'`).
 */
export function decomposeHeightClasses(heightPx: number): string[] {
  const total = Math.max(0, Math.round(heightPx));
  if (total === 0) return [];
  const classes: string[] = [];
  let rem = total;
  while (rem >= MAX_STEP_PX) {
    classes.push("vh-8192");
    rem -= MAX_STEP_PX;
  }
  for (const step of BIT_STEPS) {
    if (rem >= step.px) {
      classes.push(step.cls);
      rem -= step.px;
    }
  }
  return classes;
}

/** CSP-safe vertical spacer for virtualized block/flex lists (chat feeds, etc.). */
export const VirtualSpacer = memo(function VirtualSpacer({
  heightPx,
  position,
}: {
  readonly heightPx: number;
  readonly position?: "top" | "bottom";
}) {
  const rounded = Math.max(0, Math.round(heightPx));
  if (rounded === 0) return null;
  const classes = decomposeHeightClasses(rounded);
  return (
    <div
      aria-hidden="true"
      data-virtual-spacer={position ?? "spacer"}
      data-spacer-height={String(rounded)}
      className="pointer-events-none shrink-0 overflow-hidden"
    >
      {classes.map((cls, idx) => (
        <div key={idx} className={cls} />
      ))}
    </div>
  );
});

/** CSP-safe table spacer row (`<tr><td colSpan>`) for virtualized `<tbody>` tables. */
export const TableVirtualSpacer = memo(function TableVirtualSpacer({
  heightPx,
  colSpan,
  position,
}: {
  readonly heightPx: number;
  readonly colSpan: number;
  readonly position?: "top" | "bottom";
}) {
  const rounded = Math.max(0, Math.round(heightPx));
  if (rounded === 0) return null;
  const classes = decomposeHeightClasses(rounded);
  return (
    <tr
      aria-hidden="true"
      data-virtual-spacer={position ?? "spacer"}
      data-spacer-height={String(rounded)}
      className="border-0"
    >
      <td colSpan={colSpan} className="border-0 p-0">
        {classes.map((cls, idx) => (
          <div key={idx} className={cls} />
        ))}
      </td>
    </tr>
  );
});
