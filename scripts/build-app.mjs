// Build main, preload, and runner as CommonJS (sandboxed preload does not support ESM).
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const define = { UPDATE_PUBLIC_KEY: JSON.stringify(process.env.MERIDIAN_UPDATE_PUBLIC_KEY ? readFileSync(process.env.MERIDIAN_UPDATE_PUBLIC_KEY, "utf8") : "") };
const common = { bundle: true, platform: "node", format: "cjs", target: "node22", sourcemap: true, external: ["electron"], logLevel: "warning" };
await Promise.all([
  build({
    ...common,
    entryPoints: ["src/main/bootstrap.ts"],
    outfile: "dist/main/main.cjs",
    // Read raw archive bytes, including during verification in Electron.
    alias: { "node:fs": "original-fs" },
    external: ["electron", "original-fs"],
    define,
  }),
  build({
    ...common,
    entryPoints: ["src/main/main.ts"],
    outfile: "dist/main/application.cjs",
    define,
    // Only the updater handles raw ASAR bytes. The rest of the app uses Electron's filesystem.
    plugins: [
      {
        name: "update-archive",
        setup(builder) {
          builder.onResolve({ filter: /^node:fs$/ }, ({ importer }) => (/[\\/]updates\.ts$/.test(importer) ? { path: "original-fs", external: true } : undefined));
        },
      },
    ],
  }),
  build({ ...common, entryPoints: ["src/executor/executor.ts"], outfile: "dist/executor/executor.cjs" }),
  build({ ...common, entryPoints: ["src/preload/preload.ts"], outfile: "dist/preload/preload.cjs", sourcemap: false }),
  build({ ...common, entryPoints: ["src/preload/approval-preload.ts"], outfile: "dist/preload/approval-preload.cjs", sourcemap: false }),
  build({ ...common, entryPoints: ["src/preload/page-preview-preload.ts"], outfile: "dist/preload/page-preview-preload.cjs", sourcemap: false }),
]);
console.log("app built");
