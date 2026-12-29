"use client";

import { useEffect, useMemo, useRef } from "react";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, foldGutter, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap, SearchQuery, setSearchQuery } from "@codemirror/search";
import { classHighlighter } from "@lezer/highlight";
import { languageIdForPath, languageLabelForPath, languageMetaForPath, type CodeLanguageId } from "./code-editor-language";

export { languageIdForPath, languageLabelForPath, languageMetaForPath, type CodeLanguageId };

const LANGUAGE_LOADERS: Partial<Record<CodeLanguageId, () => Promise<Extension>>> = {
  markdown: () => import("@codemirror/lang-markdown").then((m) => m.markdown()),
  json: () => import("@codemirror/lang-json").then((m) => m.json()),
  yaml: () => import("@codemirror/lang-yaml").then((m) => m.yaml()),
  xml: () => import("@codemirror/lang-xml").then((m) => m.xml()),
  html: () => import("@codemirror/lang-html").then((m) => m.html()),
  css: () => import("@codemirror/lang-css").then((m) => m.css()),
  javascript: () => import("@codemirror/lang-javascript").then((m) => m.javascript()),
  jsx: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true })),
  typescript: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ typescript: true })),
  tsx: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true, typescript: true })),
  python: () => import("@codemirror/lang-python").then((m) => m.python()),
  sql: () => import("@codemirror/lang-sql").then((m) => m.sql()),
};

const loadedLanguageCache = new Map<CodeLanguageId, Promise<Extension>>();

/** Dynamically imports and memoizes the requested CodeMirror 6 language extension. */
export function loadLanguageExtension(id: CodeLanguageId): Promise<Extension> {
  const loader = LANGUAGE_LOADERS[id];
  if (!loader) return Promise.resolve([]);
  let pending = loadedLanguageCache.get(id);
  if (!pending) {
    pending = loader().catch(() => []);
    loadedLanguageCache.set(id, pending);
  }
  return pending;
}

let shadowWrapSheet: CSSStyleSheet | null = null;
function getShadowWrapSheet(): CSSStyleSheet | null {
  if (typeof CSSStyleSheet !== "function") return null;
  if (!shadowWrapSheet) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(":host{display:block;height:100%;min-height:0}.cm-shadow-wrap{height:100%;min-height:0}");
      shadowWrapSheet = sheet;
    } catch {
      return null;
    }
  }
  return shadowWrapSheet;
}

/**
 * The shadow root inherits color-scheme and the application palette, so a theme switch keeps the editor state.
 * Mounted into `ShadowRoot.adoptedStyleSheets` (in browser) without inline `<style>` under strict CSP `style-src 'self'`.
 */
const EDITOR_THEME = EditorView.theme(
  {
    ":host": {
      display: "block",
      height: "100%",
      minHeight: "0",
    },
    ".cm-shadow-wrap": {
      height: "100%",
      minHeight: "0",
    },
    "&": {
      height: "100%",
      color: "var(--foreground)",
      backgroundColor: "var(--background)",
      fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
      fontSize: "13px",
      lineHeight: "1.6",
    },
    ".cm-scroller": {
      overflow: "auto",
      height: "100%",
      fontFamily: "inherit",
    },
    ".cm-content": {
      padding: "12px 0",
      caretColor: "light-dark(#0369a1, #38bdf8)",
    },
    ".cm-line": {
      padding: "0 16px",
    },
    ".cm-gutters": {
      backgroundColor: "var(--sidebar)",
      color: "var(--muted-foreground)",
      borderRight: "1px solid var(--border)",
      userSelect: "none",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "var(--accent)",
      color: "var(--foreground)",
    },
    ".cm-activeLine": {
      backgroundColor: "color-mix(in srgb, var(--foreground) 4%, transparent)",
    },
    "&.cm-focused .cm-cursor": {
      borderLeftColor: "light-dark(#0369a1, #38bdf8)",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "rgba(56, 189, 248, 0.24)",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(56, 189, 248, 0.16)",
      borderRadius: "2px",
    },
    ".cm-matchingBracket": {
      backgroundColor: "var(--accent)",
      outline: "1px solid rgba(56, 189, 248, 0.55)",
    },
    ".cm-panels": {
      backgroundColor: "var(--card)",
      color: "var(--foreground)",
      borderTop: "1px solid var(--border)",
    },
    ".cm-searchMatch": {
      backgroundColor: "rgba(250, 204, 21, 0.22)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "rgba(56, 189, 248, 0.35)",
    },
    ".cm-textfield": {
      backgroundColor: "var(--background)",
      color: "var(--foreground)",
      border: "1px solid var(--input)",
      borderRadius: "6px",
      padding: "2px 6px",
    },
    ".cm-button": {
      backgroundImage: "none",
      backgroundColor: "var(--secondary)",
      color: "var(--foreground)",
      border: "1px solid var(--input)",
      borderRadius: "6px",
      padding: "2px 8px",
      cursor: "pointer",
    },
    ".tok-keyword": { color: "light-dark(#7e22ce, #c084fc)" },
    ".tok-operator": { color: "light-dark(#1d4ed8, #93c5fd)" },
    ".tok-punctuation": { color: "light-dark(#52525b, #9ca3af)" },
    ".tok-string": { color: "light-dark(#166534, #86efac)" },
    ".tok-number": { color: "light-dark(#9a3412, #fdba74)" },
    ".tok-bool, .tok-null, .tok-atom": { color: "light-dark(#9a3412, #fb923c)" },
    ".tok-propertyName": { color: "light-dark(#075985, #7dd3fc)" },
    ".tok-variableName": { color: "var(--foreground)" },
    ".tok-typeName, .tok-className": { color: "light-dark(#854d0e, #fde047)" },
    ".tok-function": { color: "light-dark(#1d4ed8, #60a5fa)" },
    ".tok-comment": { color: "var(--muted-foreground)", fontStyle: "italic" },
    ".tok-heading": { color: "var(--foreground)", fontWeight: "600" },
    ".tok-strong": { fontWeight: "600" },
    ".tok-emphasis": { fontStyle: "italic" },
    ".tok-link": { color: "light-dark(#0369a1, #38bdf8)", textDecoration: "underline" },
    ".tok-tagName": { color: "light-dark(#b91c1c, #f87171)" },
    ".tok-attributeName": { color: "light-dark(#9a3412, #fdba74)" },
    ".tok-attributeValue": { color: "light-dark(#166534, #86efac)" },
    ".tok-meta": { color: "light-dark(#52525b, #a1a1aa)" },
    ".tok-invalid": { color: "light-dark(#b91c1c, #fca5a5)", textDecoration: "underline wavy #ef4444" },
  },
);

const LARGE_READONLY_BYTES = 2 * 1024 * 1024;
const LONG_LINE_THRESHOLD = 10_000;

function hasVeryLongLine(text: string): boolean {
  let start = 0;
  while (start < text.length) {
    const nl = text.indexOf("\n", start);
    const end = nl === -1 ? text.length : nl;
    if (end - start > LONG_LINE_THRESHOLD) return true;
    if (nl === -1) break;
    start = nl + 1;
  }
  return false;
}

/** General-purpose text and code editor powered by CodeMirror 6 with syntax highlighting. */
export function CodeEditor({
  value,
  path,
  readOnly = false,
  largeFile = false,
  highlightQuery,
  jumpToLine,
  onChange,
  onSave,
  className,
}: {
  value: string;
  path: string;
  readOnly?: boolean;
  largeFile?: boolean;
  highlightQuery?: string;
  jumpToLine?: number;
  onChange?: (next: string) => void;
  onSave?: () => void;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef<Compartment | null>(null);
  if (!langCompartmentRef.current) langCompartmentRef.current = new Compartment();
  const initialValueRef = useRef(value);
  initialValueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const lang = useMemo(() => languageMetaForPath(path), [path]);
  const lightReadOnly = readOnly && (largeFile || value.length > LARGE_READONLY_BYTES || hasVeryLongLine(value));

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const langCompartment = langCompartmentRef.current!;

    // In Chromium/Electron, mount into ShadowRoot so `style-mod` uses `adoptedStyleSheets`
    // without injecting inline `<style>` or `style="..."` under CSP `style-src 'self'`.
    const supportsAdopted =
      typeof host.attachShadow === "function" &&
      typeof CSSStyleSheet === "function" &&
      typeof Document !== "undefined" &&
      "adoptedStyleSheets" in Document.prototype;

    let mountParent: Element = host;
    let mountRoot: Document | ShadowRoot = host.ownerDocument;
    if (supportsAdopted) {
      const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
      shadow.replaceChildren();
      const wrapSheet = getShadowWrapSheet();
      if (wrapSheet && !shadow.adoptedStyleSheets.includes(wrapSheet)) {
        shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, wrapSheet];
      }
      const wrap = host.ownerDocument.createElement("div");
      wrap.className = "cm-shadow-wrap";
      shadow.appendChild(wrap);
      mountParent = wrap;
      mountRoot = shadow;
    } else {
      host.replaceChildren();
    }

    const view = new EditorView({
      parent: mountParent,
      root: mountRoot,
      state: EditorState.create({
        doc: initialValueRef.current,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          ...(lightReadOnly ? [] : [foldGutter()]),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          highlightActiveLine(),
          search(),
          ...(lightReadOnly ? [] : [highlightSelectionMatches(), EditorView.lineWrapping]),
          syntaxHighlighting(classHighlighter),
          EDITOR_THEME,
          langCompartment.of([]),
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
          keymap.of([
            ...defaultKeymap,
            ...historyKeymap,
            ...searchKeymap,
            {
              key: "Mod-s",
              run: () => {
                onSaveRef.current?.();
                return true;
              },
            },
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current?.(update.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;

    let cancelled = false;
    void loadLanguageExtension(lang.id).then((ext) => {
      if (cancelled || viewRef.current !== view) return;
      view.dispatch({ effects: langCompartment.reconfigure(ext) });
    });

    return () => {
      cancelled = true;
      view.destroy();
      viewRef.current = null;
    };
  }, [lang.id, lightReadOnly, path, readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value !== current) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const trimmed = highlightQuery?.trim() ?? "";
    if (!trimmed) {
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "" })) });
      return;
    }
    const query = new SearchQuery({ search: trimmed, caseSensitive: false });
    view.dispatch({ effects: setSearchQuery.of(query) });
    const docLower = view.state.doc.toString().toLowerCase();
    const idx = docLower.indexOf(trimmed.toLowerCase());
    if (idx >= 0) {
      view.dispatch({
        selection: { anchor: idx, head: idx + trimmed.length },
        effects: EditorView.scrollIntoView(idx, { y: "center" }),
      });
    }
  }, [highlightQuery, value, path]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !jumpToLine || !Number.isFinite(jumpToLine) || jumpToLine < 1) return;
    const totalLines = view.state.doc.lines;
    const targetLine = Math.min(Math.max(1, Math.trunc(jumpToLine)), totalLines);
    const line = view.state.doc.line(targetLine);
    view.dispatch({
      selection: { anchor: line.from, head: line.to },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
  }, [jumpToLine, value, path]);

  return (
    <div
      ref={hostRef}
      data-testid="code-editor"
      data-language={lang.label}
      data-readonly={String(readOnly)}
      data-light-mode={String(lightReadOnly)}
      data-highlight-query={highlightQuery?.trim() ?? ""}
      data-jump-line={jumpToLine ? String(jumpToLine) : ""}
      className={className ?? "h-full min-h-0 w-full"}
    />
  );
}
