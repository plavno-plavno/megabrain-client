/**
 * Safe rendering of model output (task 4.3): parses a Markdown subset into React elements.
 * Raw HTML is not interpreted (rendered as text); links allow http(s) only and open exclusively via main (`link.open`).
 */
import { Fragment, type ReactNode } from "react";
import { FileText, MessageSquare } from "lucide-react";
import type { CitationRef, ContextAnchor } from "../../src/shared/context";
import { useT, type T } from "./i18n";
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
type OpenCitation = (citation: CitationRef) => void;

export interface InlineCitationOpts {
  readonly citationsByIndex?: ReadonlyMap<number, CitationRef>;
  readonly onOpenCitation?: OpenCitation;
}

function buildCitationsMap(citations: readonly CitationRef[] | undefined): ReadonlyMap<number, CitationRef> | undefined {
  if (!citations || citations.length === 0) return undefined;
  const map = new Map<number, CitationRef>();
  for (const c of citations) {
    if (!map.has(c.index)) map.set(c.index, c);
  }
  return map;
}

function renderTextChunk(chunk: string, highlightQuery?: string): ReactNode {
  if (!highlightQuery?.trim()) return chunk;
  const ranges = findQueryRanges(chunk, highlightQuery);
  return ranges.length > 0 ? <HighlightedText text={chunk} ranges={ranges} /> : chunk;
}

/** Inline formatting: `code`, **bold**, *italic*, [text](url), and matched citation markers `[1]`. */
export function renderInline(
  text: string,
  openLink: OpenLink,
  key = "i",
  highlightQuery?: string,
  citationOpts?: InlineCitationOpts,
): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))|(\[(\d+)\])/g;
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
    else if (m[2]) out.push(<strong key={k}>{renderInline(tok.slice(2, -2), openLink, k, highlightQuery, citationOpts)}</strong>);
    else if (m[3]) out.push(<em key={k}>{renderInline(tok.slice(1, -1), openLink, k, highlightQuery, citationOpts)}</em>);
    else if (m[4]) {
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
    } else if (m[5] && m[6]) {
      const idx = Number.parseInt(m[6], 10);
      const cit = citationOpts?.citationsByIndex?.get(idx);
      if (cit) {
        out.push(
          <button
            key={k}
            type="button"
            data-testid="citation-chip"
            data-citation-index={String(cit.index)}
            title={cit.sectionPath ? `${cit.title} · ${cit.sectionPath}` : cit.title}
            onClick={() => citationOpts?.onOpenCitation?.(cit)}
            className="mx-0.5 inline-flex cursor-pointer items-center rounded-md border border-brand/30 bg-brand/10 px-1.5 py-0 text-[0.78em] font-medium leading-tight text-brand align-baseline transition-colors hover:bg-brand hover:text-primary-foreground"
          >
            [{cit.index}]
          </button>,
        );
      } else {
        out.push(<Fragment key={k}>{renderTextChunk(tok, highlightQuery)}</Fragment>);
      }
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
export function Markdown({
  text,
  openLink,
  highlightQuery,
  citations,
  onOpenCitation,
}: {
  text: string;
  openLink: OpenLink;
  highlightQuery?: string;
  citations?: readonly CitationRef[];
  onOpenCitation?: OpenCitation;
}) {
  const citationsByIndex = buildCitationsMap(citations);
  const citOpts: InlineCitationOpts | undefined = citationsByIndex ? { citationsByIndex, onOpenCitation } : undefined;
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
          {renderInline(h[2] as string, openLink, `h${b}`, highlightQuery, citOpts)}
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
        children: renderInline(c, openLink, k, highlightQuery, citOpts),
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
              {renderInline(q, openLink, `q${b}-${j}`, highlightQuery, citOpts)}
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
            <li key={j}>{renderInline(it, openLink, `l${b}-${j}`, highlightQuery, citOpts)}</li>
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
            {renderInline(p, openLink, `p${b}-${j}`, highlightQuery, citOpts)}
          </Fragment>
        ))}
      </p>,
    );
    b += 1;
  }
  return <div className="break-words">{blocks}</div>;
}

/** Formats a human-readable anchor location without technical ML jargon. */
export function formatCitationLocation(anchor: ContextAnchor, t: T): string | null {
  switch (anchor.kind) {
    case "pdf":
      return t("стр. {page}", { page: anchor.page });
    case "code":
      return t("строка {line}", { line: anchor.lineStart });
    case "doc":
      return anchor.heading ? t("раздел «{heading}»", { heading: anchor.heading }) : null;
    case "message":
      return t("сообщение");
    case "image":
      return anchor.page ? t("стр. {page}", { page: anchor.page }) : null;
    case "table":
      return anchor.sheet;
    case "db":
      return anchor.table;
    case "audio":
      return null;
  }
}

/** Compact "Sources" block rendered under assistant messages with citations (zero ML jargon). */
export function CitationList({
  citations,
  onOpenCitation,
}: {
  citations?: readonly CitationRef[];
  onOpenCitation?: OpenCitation;
}) {
  const t = useT();
  if (!citations || citations.length === 0) return null;
  return (
    <div className="mt-3 border-t border-border/60 pt-2.5" data-testid="citation-list">
      <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t("Источники")}</p>
      <div className="flex flex-wrap gap-1.5">
        {citations.map((c) => {
          const loc = formatCitationLocation(c.anchor, t);
          const isMsg = c.anchor.kind === "message";
          return (
            <button
              key={`${c.index}-${c.citationId}`}
              type="button"
              data-testid="citation-source-item"
              data-citation-index={String(c.index)}
              onClick={() => onOpenCitation?.(c)}
              title={c.snippet || c.title}
              aria-label={t("Открыть источник: {title}", { title: c.title })}
              className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-secondary/60 px-2.5 py-1 text-start text-xs text-foreground/90 transition-colors hover:border-brand/50 hover:bg-accent"
            >
              <span className="shrink-0 font-mono text-[11px] font-semibold text-brand">[{c.index}]</span>
              {isMsg ? <MessageSquare className="size-3 shrink-0 text-muted-foreground" /> : <FileText className="size-3 shrink-0 text-muted-foreground" />}
              <span className="truncate font-medium">{c.title}</span>
              {loc ? <span className="shrink-0 text-muted-foreground">· {loc}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
