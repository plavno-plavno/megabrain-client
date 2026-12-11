/**
 * Letter roll on hovering a parent with the `roll` class: each letter slides up while a duplicate
 * slides into its place, staggered by 25 ms per letter (styles in globals.css, `.roll-char`).
 * Screen readers read the text once: the duplicates are hidden.
 */
export function RollingText({ text, className }: { text: string; className?: string }) {
  return (
    <span className={className} aria-label={text}>
      <span aria-hidden="true">
        {Array.from(text).map((ch, i) =>
          ch === " " ? (
            <span key={i} className="roll-space" />
          ) : (
            <span key={i} className="roll-char">
              <span>{ch}</span>
              <span>{ch}</span>
            </span>
          ),
        )}
      </span>
    </span>
  );
}

/** Heading that reveals word-by-word from behind a mask. */
export function MaskedHeading({ text, className, as: Tag = "h2" }: { text: string; className?: string; as?: "h1" | "h2" }) {
  return (
    <Tag className={className} aria-label={text}>
      {text.split(" ").map((w, i) => (
        <span key={i} className="mask-line" aria-hidden="true">
          <span>{w}&nbsp;</span>
        </span>
      ))}
    </Tag>
  );
}
