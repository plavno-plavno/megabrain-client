import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = new URL("..", import.meta.url).pathname;
const OUT_DIR = join(ROOT, "renderer", "out");
const INDEX_HTML = join(OUT_DIR, "index.html");
const BASELINE_STARTUP_BYTES = 1_740_000; // 1.74 MB baseline from audit
const MIN_REDUCTION_RATIO = 0.45;

describe("startup JS bundle composition (Stage 2)", () => {
  it("client-ui-performance: Стартовый экран не загружает CodeMirror 6 и языковые грамматики", () => {
    expect(existsSync(INDEX_HTML)).toBe(true);
    const html = readFileSync(INDEX_HTML, "utf8");
    const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)]
      .map((m) => m[1]!)
      .filter((src) => !src.includes("polyfills"));
    const uniqueSrcs = [...new Set(srcs)];
    expect(uniqueSrcs.length).toBeGreaterThan(0);

    let totalBytes = 0;
    for (const src of uniqueSrcs) {
      const fullPath = join(OUT_DIR, src.replace(/^\/+/, ""));
      expect(existsSync(fullPath)).toBe(true);
      const size = statSync(fullPath).size;
      totalBytes += size;
      const content = readFileSync(fullPath, "utf8");
      expect(content, `startup chunk ${src} must not bundle CodeMirror or Lezer`).not.toMatch(
        /@codemirror\/|@lezer\/|cm-editor|cm-scroller/,
      );
    }

    const maxAllowedBytes = Math.floor(BASELINE_STARTUP_BYTES * (1 - MIN_REDUCTION_RATIO));
    expect(totalBytes).toBeLessThanOrEqual(maxAllowedBytes);

    // Verify lazy CodeMirror / grammar chunks exist as separate non-startup chunks.
    const chunksDir = join(OUT_DIR, "_next", "static", "chunks");
    const startupFiles = new Set(uniqueSrcs.map((s) => s.split("/").pop()));
    const lazyJsFiles = readdirSync(chunksDir).filter((f) => f.endsWith(".js") && !startupFiles.has(f));
    const hasLazyCodeMirror = lazyJsFiles.some((f) =>
      /cm-editor|cm-scroller/.test(readFileSync(join(chunksDir, f), "utf8")),
    );
    expect(hasLazyCodeMirror).toBe(true);
  });
});
