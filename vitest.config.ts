import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const alias = { "@": fileURLToPath(new URL("./renderer", import.meta.url)) };

export default defineConfig({
  resolve: { alias },
  test: {
    passWithNoTests: true,
    projects: [
      { resolve: { alias }, test: { name: "unit", environment: "node", include: ["src/**/*.test.ts", "scripts/**/*.test.ts"], exclude: ["**/*.int.test.ts"] } },
      { resolve: { alias }, esbuild: { jsx: "automatic" }, test: { name: "component", environment: "jsdom", include: ["renderer/**/*.test.tsx", "renderer/**/*.test.ts"] } },
      { resolve: { alias }, test: { name: "integration", environment: "node", include: ["src/**/*.int.test.ts", "test/int/**/*.test.ts"], testTimeout: 30_000 } },
    ],
  },
});
