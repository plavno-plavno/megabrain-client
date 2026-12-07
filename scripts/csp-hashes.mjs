// Задача 1.1a: хэши встроенных скриптов статического экспорта Next.js для CSP без 'unsafe-inline'.
// Пишет renderer/out/csp.json: { "<страница>.html": ["'sha256-…'", …] }. main выставляет CSP по этому файлу.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

const out = new URL("../renderer/out/", import.meta.url).pathname;
const pages = {};
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name.endsWith(".html")) pages[relative(out, p).split("\\").join("/")] = hashes(readFileSync(p, "utf8"));
  }
};
// Встроенный скрипт — <script> без src; хэш считается по его содержимому как есть.
export function hashes(html) {
  const found = new Set();
  for (const m of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    found.add(`'sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}'`);
  }
  // Встроенные стили и обработчики событий в разметке CSP запретит — сборка не должна их содержать.
  if (/<style[\s>]/i.test(html) || /\son[a-z]+=/i.test(html) || /\sstyle="/i.test(html)) {
    throw new Error("static export contains inline styles or event handlers; strict CSP would block them");
  }
  return [...found];
}
walk(out);
writeFileSync(join(out, "csp.json"), JSON.stringify(pages, null, 1));
console.log(`csp.json: ${Object.keys(pages).length} pages, ${Object.values(pages).reduce((n, h) => n + h.length, 0)} inline script hashes`);
