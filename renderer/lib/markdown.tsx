/**
 * Безопасное отображение вывода модели (задача 4.3): подмножество Markdown разбирается в элементы React.
 * HTML не интерпретируется (выводится как текст), ссылки — только http(s) и только через main (`link.open`).
 */
import { Fragment, type ReactNode } from "react";

const SAFE_URL = /^https?:\/\/[^\s]+$/i;

export function isSafeUrl(url: string): boolean {
  if (!SAFE_URL.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

type OpenLink = (url: string) => void;

/** Встроенная разметка: `код`, **жирный**, *курсив*, [текст](ссылка). */
export function renderInline(text: string, openLink: OpenLink, key = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const k = `${key}-${n++}`;
    if (m[1])
      out.push(
        <code key={k} className="rounded bg-muted px-1 font-mono text-[0.9em]">
          {tok.slice(1, -1)}
        </code>,
      );
    else if (m[2]) out.push(<strong key={k}>{renderInline(tok.slice(2, -2), openLink, k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{renderInline(tok.slice(1, -1), openLink, k)}</em>);
    else {
      const [, label = "", url = ""] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok) ?? [];
      if (isSafeUrl(url))
        out.push(
          <a
            key={k}
            href={url}
            className="text-primary underline underline-offset-2"
            onClick={(e) => {
              e.preventDefault();
              openLink(url);
            }}
          >
            {label}
          </a>,
        );
      else out.push(tok);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Блоки: код в ```, заголовки, списки, абзацы. */
export function Markdown({ text, openLink }: { text: string; openLink: OpenLink }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let b = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    if (line.startsWith("```")) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] as string).startsWith("```")) body.push(lines[i++] as string);
      i += 1;
      blocks.push(
        <pre key={b++} className="my-2 overflow-x-auto rounded bg-muted p-3 font-mono text-sm">
          {body.join("\n")}
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(
        <p key={b} className="mt-3 mb-1 font-semibold">
          {renderInline(h[2] as string, openLink, `h${b}`)}
        </p>,
      );
      b += 1;
      i += 1;
      continue;
    }
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i] as string)) items.push((lines[i++] as string).replace(/^\s*([-*]|\d+[.)])\s+/, ""));
      const Tag = ordered ? "ol" : "ul";
      blocks.push(
        <Tag key={b} className={`my-1 ps-6 ${ordered ? "list-decimal" : "list-disc"}`}>
          {items.map((it, j) => (
            <li key={j}>{renderInline(it, openLink, `l${b}-${j}`)}</li>
          ))}
        </Tag>,
      );
      b += 1;
      continue;
    }
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] as string).trim() !== "" &&
      !(lines[i] as string).startsWith("```") &&
      !/^(#{1,4})\s/.test(lines[i] as string) &&
      !/^\s*([-*]|\d+[.)])\s+/.test(lines[i] as string)
    )
      para.push(lines[i++] as string);
    blocks.push(
      <p key={b} className="my-1 whitespace-pre-wrap">
        {para.map((p, j) => (
          <Fragment key={j}>
            {j > 0 ? "\n" : null}
            {renderInline(p, openLink, `p${b}-${j}`)}
          </Fragment>
        ))}
      </p>,
    );
    b += 1;
  }
  return <div className="break-words">{blocks}</div>;
}
