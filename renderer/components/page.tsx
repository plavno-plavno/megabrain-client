import type { FormEvent, ReactNode } from "react";
import { MaskedHeading } from "@/components/ui/rolling-text";
import { useSmoothScroll } from "@/lib/smooth-scroll";

/** Section page: unmasked heading, subtitle, and staggered rising content. */
export function Page({
  testId,
  title,
  lead,
  actions,
  wide,
  children,
  as = "div",
  onSubmit,
}: {
  testId: string;
  title: string;
  lead?: string;
  actions?: ReactNode;
  wide?: boolean | "full";
  children: ReactNode;
  as?: "div" | "form";
  onSubmit?: (e: FormEvent) => void;
}) {
  const Tag = as;
  const { ref } = useSmoothScroll<HTMLDivElement>();
  return (
    <div ref={ref} className="h-full overflow-y-auto">
      <Tag
        data-testid={testId}
        onSubmit={onSubmit}
        className={
          wide
            ? wide === "full"
              ? "stagger mx-auto max-w-7xl space-y-5 px-4 py-5 lg:px-8 lg:py-8 [&>*]:anim-rise"
              : "stagger mx-auto max-w-5xl space-y-3 px-3 py-4 @md:space-y-5 @md:px-6 @md:py-5 @2xl:px-8 @2xl:py-8 [&>*]:anim-rise"
            : "stagger mx-auto max-w-2xl space-y-6 px-6 py-12 [&>*]:anim-rise"
        }
      >
        <div className={actions ? "flex flex-wrap items-center justify-between gap-3" : undefined}>
          <div className="min-w-0">
            <MaskedHeading text={title} className={wide ? "text-xl font-semibold tracking-tight @lg:text-3xl" : "text-3xl font-semibold tracking-tight"} />
            {lead && <p className="mt-2 text-sm text-muted-foreground">{lead}</p>}
          </div>
          {actions}
        </div>
        {children}
      </Tag>
    </div>
  );
}
