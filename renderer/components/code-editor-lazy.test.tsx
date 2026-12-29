import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { MegabrainApi } from "@/lib/api";
import { languageIdForPath, languageLabelForPath } from "./code-editor-language";
import { FilePreviewPane } from "./markdown-preview";

describe("Lazy CodeEditor & dynamic language grammars", () => {
  const needsRangeGeometry = typeof Range.prototype.getClientRects !== "function";
  beforeAll(() => {
    if (needsRangeGeometry) {
      Object.defineProperties(Range.prototype, {
        getClientRects: { configurable: true, value: () => [] },
        getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
      });
    }
  });
  afterAll(() => {
    if (needsRangeGeometry) {
      Reflect.deleteProperty(Range.prototype, "getClientRects");
      Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    }
  });
  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("client-ui-performance: Отображение языковой метки без импорта CodeEditor", () => {
    const langSrc = readFileSync(resolve(process.cwd(), "renderer/components/code-editor-language.ts"), "utf8");
    expect(langSrc).not.toMatch(/from\s+["']@(codemirror|lezer)\//);
    expect(langSrc).not.toMatch(/\bimport\s*\(/);

    const previewSrc = readFileSync(resolve(process.cwd(), "renderer/components/markdown-preview.tsx"), "utf8");
    expect(previewSrc).not.toMatch(/import\s+\{[^}]*CodeEditor[^}]*\}\s+from\s+["']@\/components\/code-editor["']/);

    expect(languageLabelForPath("src/app.tsx")).toBe("TSX");
    expect(languageLabelForPath("src/index.ts")).toBe("TypeScript");
    expect(languageLabelForPath("scripts/run.py")).toBe("Python");
    expect(languageLabelForPath("docs/schema.sql")).toBe("SQL");
    expect(languageLabelForPath("docs/notes.txt")).toBe("Plain Text");
    expect(languageIdForPath("src/app.tsx")).toBe("tsx");
    expect(languageIdForPath("scripts/run.py")).toBe("python");
  });

  it("client-ui-performance: Динамическая подгрузка грамматики при открытии файла кода в 60% панели", async () => {
    // Verify code-editor.tsx has zero static @codemirror/lang-* imports and zero wrap.style.height inline styles.
    const editorSrc = readFileSync(resolve(process.cwd(), "renderer/components/code-editor.tsx"), "utf8");
    expect(editorSrc).not.toMatch(/^\s*import\s+.*from\s+["']@codemirror\/lang-/m);
    expect(editorSrc).not.toContain("wrap.style.height");

    const readSpaceText = vi.fn(async (p: string) => ({
      ok: true as const,
      value: p.endsWith(".py")
        ? 'def greet(name: str) -> str:\n    return f"Hello {name}"\n'
        : 'export function greet(name: string): string {\n  return `Hello ${name}`;\n}\n',
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      readSpaceText,
      onEvent: () => () => undefined,
    };

    const tsRender = render(<FilePreviewPane path="docs/app.ts" canEdit={false} onClose={vi.fn()} />);
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("editor-language").textContent).toBe("TypeScript");

    const tsHost = await screen.findByTestId("code-editor");
    expect(tsHost.getAttribute("data-language")).toBe("TypeScript");
    const tsRoot = tsHost.shadowRoot ?? tsHost;
    await waitFor(() => expect(tsRoot.querySelector(".tok-keyword")).toBeTruthy());
    expect(tsRender.container.querySelectorAll("[style]")).toHaveLength(0);
    tsRender.unmount();

    const pyRender = render(<FilePreviewPane path="docs/script.py" canEdit={false} onClose={vi.fn()} />);
    expect(screen.getByTestId("editor-language").textContent).toBe("Python");
    const pyHost = await screen.findByTestId("code-editor");
    const pyRoot = pyHost.shadowRoot ?? pyHost;
    await waitFor(() => expect(pyRoot.querySelector(".tok-keyword")).toBeTruthy());
    expect(pyRender.container.querySelectorAll("[style]")).toHaveLength(0);
  });
});
