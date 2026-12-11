// Task 1.1a: inline script hashes for Next.js static export to enforce CSP without 'unsafe-inline'.
// Writes renderer/out/csp.json: { "<page>.html": ["'sha256-…'", …] }. main sets CSP from this file.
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
// An inline script is a <script> without src; the hash is computed over its raw contents.
export function hashes(html) {
  const found = new Set();
  for (const m of html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    found.add(`'sha256-${createHash("sha256").update(m[1], "utf8").digest("base64")}'`);
  }
  // CSP blocks inline styles and event handlers in markup — the build must not contain them.
  if (/<style[\s>]/i.test(html) || /\son[a-z]+=/i.test(html) || /\sstyle="/i.test(html)) {
    throw new Error("static export contains inline styles or event handlers; strict CSP would block them");
  }
  return [...found];
}
walk(out);
writeFileSync(join(out, "csp.json"), JSON.stringify(pages, null, 1));
console.log(`csp.json: ${Object.keys(pages).length} pages, ${Object.values(pages).reduce((n, h) => n + h.length, 0)} inline script hashes`);
