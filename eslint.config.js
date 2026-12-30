import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules", "dist", "release", "renderer/.next", "renderer/out", "coverage", "test-results", "renderer/next-env.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // Model output is untrusted text (`conversation` spec): HTML is never injected into the UI.
      "no-restricted-properties": ["error", { property: "innerHTML" }, { property: "outerHTML" }],
      "no-restricted-syntax": ["error", { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: "Вывод модели отображается только как текст" }],
    },
  },
  {
    files: ["download-site/site.js"],
    languageOptions: {
      globals: Object.fromEntries("document window location navigator URL HTMLElement HTMLDetailsElement IntersectionObserver setTimeout matchMedia".split(" ").map((name) => [name, "readonly"])),
    },
  },
  { files: ["scripts/**/*.mjs", "download-site/*.mjs"], languageOptions: { globals: { console: "readonly", process: "readonly", URL: "readonly" } } },
);
