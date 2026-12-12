/**
 * Safe rendering of model output (task 4.3): parses a Markdown subset into React elements.
 * Raw HTML is not interpreted (rendered as text); links allow http(s) only and open exclusively via main (`link.open`).
 */
import { Fragment, type ReactNode } from "react";
import { findQueryRanges, HighlightedText } from "./search-highlight";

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

function renderTextChunk(chunk: string, highlightQuery?: string): ReactNode {
  if (!highlightQuery?.trim()) return chunk;
  const ranges = findQueryRanges(chunk, highlightQuery);
  return ranges.length > 0 ? <HighlightedText text={chunk} ranges={ranges} /> : chunk;
}

/** Inline formatting: `code`, **bold**, *italic*, [text](url). */
export function renderInline(text: string, openLink: OpenLink, key = "i", highlightQuery?: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(<Fragment key={`${key}-t${n++}`}>{renderTextChunk(text.slice(last, m.index), highlightQuery)}</Fragment>);
    const tok = m[0];
    const k = `${key}-${n++}`;
    if (m[1])
      out.push(
        <code key={k} className="rounded bg-muted px-1 font-mono text-[0.9em]">
          {renderTextChunk(tok.slice(1, -1), highlightQuery)}
        </code>,
      );
    else if (m[2]) out.push(<strong key={k}>{renderInline(tok.slice(2, -2), openLink, k, highlightQuery)}</strong>);
    else if (m[3]) out.push(<em key={k}>{renderInline(tok.slice(1, -1), openLink, k, highlightQuery)}</em>);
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
            {renderTextChunk(label, highlightQuery)}
          </a>,
        );
      else out.push(<Fragment key={k}>{renderTextChunk(tok, highlightQuery)}</Fragment>);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(<Fragment key={`${key}-tail`}>{renderTextChunk(text.slice(last), highlightQuery)}</Fragment>);
  return out;
}

/** Table row cells `| a | b |`: outer pipes are optional, `\\|` escapes a pipe inside a cell. */
export function tableCells(line: string): string[] {
  const t = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const isTableStart = (lines: string[], i: number) => (lines[i] as string).includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1] as string);
const HR = /^\s*([-*_])(\s*\1){2,}\s*$/;

/** Blocks: fenced code in ```, headings, tables, blockquotes, horizontal rules, lists, paragraphs. */
export function Markdown({ text, openLink, highlightQuery }: { text: string; openLink: OpenLink; highlightQuery?: string }) {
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
          {renderTextChunk(body.join("\n"), highlightQuery)}
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(
        <p key={b} className="mt-3 mb-1 font-semibold">
          {renderInline(h[2] as string, openLink, `h${b}`, highlightQuery)}
        </p>,
      );
      b += 1;
      i += 1;
      continue;
    }
    if (isTableStart(lines, i)) {
      const head = tableCells(line);
      const align = tableCells(lines[i + 1] as string).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : "left"));
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] as string).includes("|") && (lines[i] as string).trim() !== "") rows.push(tableCells(lines[i++] as string));
      const cell = (c: string, j: number, k: string) => ({
        key: k,
        style: { textAlign: align[j] ?? "left" } as const,
        children: renderInline(c, openLink, k, highlightQuery),
      });
      blocks.push(
        <div key={b} className="my-2 overflow-x-auto" data-testid="md-table">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr>
                {head.map((c, j) => {
                  const x = cell(c, j, `t${b}-h${j}`);
                  return (
                    <th key={x.key} style={x.style} className="border-b border-border px-2 py-1 font-semibold">
                      {x.children}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri} className="border-b border-border/50 last:border-0">
                  {head.map((_, j) => {
                    const x = cell(r[j] ?? "", j, `t${b}-${ri}-${j}`);
                    return (
                      <td key={x.key} style={x.style} className="px-2 py-1 align-top">
                        {x.children}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      b += 1;
      continue;
    }
    if (HR.test(line)) {
      blocks.push(<hr key={b++} className="my-3 border-border" />);
      i += 1;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] as string)) quote.push((lines[i++] as string).replace(/^\s*>\s?/, ""));
      blocks.push(
        <blockquote key={b} className="my-2 border-s-2 border-border ps-3 text-muted-foreground">
          {quote.map((q, j) => (
            <p key={j} className="my-0.5">
              {renderInline(q, openLink, `q${b}-${j}`, highlightQuery)}
            </p>
          ))}
        </blockquote>,
      );
      b += 1;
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
            <li key={j}>{renderInline(it, openLink, `l${b}-${j}`, highlightQuery)}</li>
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
      !/^\s*([-*]|\d+[.)])\s+/.test(lines[i] as string) &&
      !isTableStart(lines, i) &&
      !HR.test(lines[i] as string) &&
      !/^\s*>\s?/.test(lines[i] as string)
    )
      para.push(lines[i++] as string);
    blocks.push(
      <p key={b} className="my-1 whitespace-pre-wrap">
        {para.map((p, j) => (
          <Fragment key={j}>
            {j > 0 ? "\n" : null}
            {renderInline(p, openLink, `p${b}-${j}`, highlightQuery)}
          </Fragment>
        ))}
      </p>,
    );
    b += 1;
  }
  return <div className="break-words">{blocks}</div>;
}
