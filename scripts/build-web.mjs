import { build } from "esbuild";

await Promise.all([
  build({
    entryPoints: ["src/web/start.ts", "src/web/document-worker.ts"],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    outdir: "dist/web",
    outExtension: { ".js": ".cjs" },
  }),
  build({ entryPoints: ["src/web/browser.ts"], bundle: true, target: "es2022", minify: true, platform: "browser", outfile: "dist/web/browser.js" }),
]);
