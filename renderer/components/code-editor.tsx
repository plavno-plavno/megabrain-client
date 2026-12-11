"use client";

import { useEffect, useRef } from "react";
import { EditorState, type Extension } from "@codemirror/state";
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
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { classHighlighter } from "@lezer/highlight";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { sql } from "@codemirror/lang-sql";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";

export interface EditorLanguage {
  readonly label: string;
  readonly extension: Extension;
}

/** Resolves the CodeMirror 6 highlighting language and label from the file extension. */
export function languageForPath(path: string): EditorLanguage {
  const m = /\.([a-z0-9]+)$/i.exec(path);
  const ext = m?.[1]?.toLowerCase() ?? "";
  switch (ext) {
    case "md":
    case "markdown":
      return { label: "Markdown", extension: markdown() };
    case "json":
    case "jsonl":
      return { label: "JSON", extension: json() };
    case "yaml":
    case "yml":
      return { label: "YAML", extension: yaml() };
    case "xml":
    case "svg":
      return { label: "XML", extension: xml() };
    case "html":
    case "htm":
      return { label: "HTML", extension: html() };
    case "css":
    case "scss":
      return { label: "CSS", extension: css() };
    case "js":
    case "mjs":
    case "cjs":
      return { label: "JavaScript", extension: javascript() };
    case "jsx":
      return { label: "JSX", extension: javascript({ jsx: true }) };
    case "ts":
      return { label: "TypeScript", extension: javascript({ typescript: true }) };
    case "tsx":
      return { label: "TSX", extension: javascript({ jsx: true, typescript: true }) };
    case "py":
      return { label: "Python", extension: python() };
    case "sql":
      return { label: "SQL", extension: sql() };
    case "csv":
    case "tsv":
      return { label: ext.toUpperCase(), extension: [] };
    case "log":
      return { label: "Log", extension: [] };
    default:
      return { label: "Plain Text", extension: [] };
  }
}

/**
 * Static dark theme and `.tok-*` colors for `classHighlighter`.
 * Mounted into `ShadowRoot.adoptedStyleSheets` (in browser) without inline `<style>` under strict CSP `style-src 'self'`.
 */
const DARK_EDITOR_THEME = EditorView.theme(
  {
    ":host": {
      display: "block",
      height: "100%",
      minHeight: "0",
    },
    "&": {
      height: "100%",
      color: "#f5f5f5",
      backgroundColor: "#0a0a0a",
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
      caretColor: "#38bdf8",
    },
    ".cm-line": {
      padding: "0 16px",
    },
    ".cm-gutters": {
      backgroundColor: "#0f0f10",
      color: "#6b7280",
      borderRight: "1px solid #242424",
      userSelect: "none",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "#18181b",
      color: "#e5e7eb",
    },
    ".cm-activeLine": {
      backgroundColor: "rgba(255, 255, 255, 0.04)",
    },
    "&.cm-focused .cm-cursor": {
      borderLeftColor: "#38bdf8",
    },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "rgba(56, 189, 248, 0.24)",
    },
    ".cm-selectionMatch": {
      backgroundColor: "rgba(56, 189, 248, 0.16)",
      borderRadius: "2px",
    },
    ".cm-matchingBracket": {
      backgroundColor: "rgba(255, 255, 255, 0.14)",
      outline: "1px solid rgba(56, 189, 248, 0.55)",
    },
    ".cm-panels": {
      backgroundColor: "#141416",
      color: "#f5f5f5",
      borderTop: "1px solid #242424",
    },
    ".cm-searchMatch": {
      backgroundColor: "rgba(250, 204, 21, 0.22)",
    },
    ".cm-searchMatch.cm-searchMatch-selected": {
      backgroundColor: "rgba(56, 189, 248, 0.35)",
    },
    ".cm-textfield": {
      backgroundColor: "#1d1d20",
      color: "#f5f5f5",
      border: "1px solid #343434",
      borderRadius: "6px",
      padding: "2px 6px",
    },
    ".cm-button": {
      backgroundImage: "none",
      backgroundColor: "#26262a",
      color: "#f5f5f5",
      border: "1px solid #343434",
      borderRadius: "6px",
      padding: "2px 8px",
      cursor: "pointer",
    },
    ".tok-keyword": { color: "#c084fc" },
    ".tok-operator": { color: "#93c5fd" },
    ".tok-punctuation": { color: "#9ca3af" },
    ".tok-string": { color: "#86efac" },
    ".tok-number": { color: "#fdba74" },
    ".tok-bool, .tok-null, .tok-atom": { color: "#fb923c" },
    ".tok-propertyName": { color: "#7dd3fc" },
    ".tok-variableName": { color: "#e5e7eb" },
    ".tok-typeName, .tok-className": { color: "#fde047" },
    ".tok-function": { color: "#60a5fa" },
    ".tok-comment": { color: "#6b7280", fontStyle: "italic" },
    ".tok-heading": { color: "#ffffff", fontWeight: "600" },
    ".tok-strong": { fontWeight: "600" },
    ".tok-emphasis": { fontStyle: "italic" },
    ".tok-link": { color: "#38bdf8", textDecoration: "underline" },
    ".tok-tagName": { color: "#f87171" },
    ".tok-attributeName": { color: "#fdba74" },
    ".tok-attributeValue": { color: "#86efac" },
    ".tok-meta": { color: "#a1a1aa" },
    ".tok-invalid": { color: "#fca5a5", textDecoration: "underline wavy #ef4444" },
  },
  { dark: true },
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
  onChange,
  onSave,
  className,
}: {
  value: string;
  path: string;
  readOnly?: boolean;
  largeFile?: boolean;
  onChange?: (next: string) => void;
  onSave?: () => void;
  className?: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const initialValueRef = useRef(value);
  initialValueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const lang = languageForPath(path);
  const lightReadOnly = readOnly && (largeFile || value.length > LARGE_READONLY_BYTES || hasVeryLongLine(value));

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    // In Chromium/Electron, mount into ShadowRoot so `style-mod` uses `adoptedStyleSheets`
    // without injecting inline `<style>` under CSP `style-src 'self'`.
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
      const wrap = host.ownerDocument.createElement("div");
      wrap.className = "cm-shadow-wrap";
      wrap.style.height = "100%";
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
          ...(lightReadOnly ? [] : [highlightSelectionMatches(), EditorView.lineWrapping]),
          syntaxHighlighting(classHighlighter),
          DARK_EDITOR_THEME,
          lang.extension,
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

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [lang.extension, lightReadOnly, path, readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (value !== current) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } });
    }
  }, [value]);

  return (
    <div
      ref={hostRef}
      data-testid="code-editor"
      data-language={lang.label}
      data-readonly={String(readOnly)}
      data-light-mode={String(lightReadOnly)}
      className={className ?? "h-full min-h-0 w-full"}
    />
  );
}
