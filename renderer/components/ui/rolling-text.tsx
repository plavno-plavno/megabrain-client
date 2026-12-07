/**
 * Перекат букв при наведении на родителя с классом `roll`: каждая буква уезжает вверх, на её место
 * выезжает копия, с задержкой 25 мс между буквами (стили — globals.css, `.roll-char`).
 * Для экранного диктора текст читается один раз: копии скрыты.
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

/** Заголовок, проявляющийся из-под маски по словам. */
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
