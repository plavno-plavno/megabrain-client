import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { RollingText } from "./rolling-text";

type Variant = "default" | "outline" | "ghost" | "destructive";
const styles: Record<Variant, string> = {
  // White button: fills with black from the center on hover, inverting the text.
  default: "fill-hover border border-white bg-white text-black [--fill:#000] [--fill-fg:#fff]",
  // Outlined: fills with white.
  outline: "fill-hover border border-input bg-transparent text-foreground [--fill:#fff] [--fill-fg:#000]",
  ghost: "text-foreground/85 transition-colors hover:bg-accent hover:text-foreground",
  destructive: "fill-hover border border-destructive bg-transparent text-destructive [--fill:var(--destructive)] [--fill-fg:#000]",
};

/** Button; string label rolls letter-by-letter on hover. */
export function Button({ variant = "default", className, children, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      className={cn(
        "roll inline-flex items-center justify-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40",
        styles[variant],
        className,
      )}
      {...props}
    >
      {typeof children === "string" ? <RollingText text={children} /> : children}
    </button>
  );
}
