// Client translation keys: all string literals containing Cyrillic in UI code (comments excluded).
// `node scripts/i18n-keys.mjs` writes the key list to renderer/lib/i18n/keys.json and reports missing translations;
// `--check` exits non-zero if any dictionary is missing a key or Cyrillic remains in JSX outside t() (for CI).
// Dictionaries are shared between renderer and main (src/main/i18n.ts). Strings for the model and server (tool outputs,
// device pipeline, protocol) are not translated and do not belong here.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
// All of renderer plus main/shared — user-facing strings: OS notifications, system dialogs,
// window titles, exit reasons, and errors rendered via t().
const DIRS = ["renderer/app", "renderer/components", "renderer/lib", "src/main", "src/shared"];
const SKIP = [
  /\.(test|e2e|int\.test)\.tsx?$/,
  // Device pipeline, runner, and gateway: strings go to the model and server.
  /^src\/main\/device\//,
  /^src\/main\/gateway\//,
  /^src\/main\/executor-host\.ts$/,
  /^src\/shared\/fs\//,
  /^src\/shared\/executor-protocol\.ts$/,
];
const CYR = /[А-Яа-яЁё]/;
const LANGS = ["en", "de", "es", "sv", "fi", "pl", "ar", "ur"];
const I18N = "renderer/lib/i18n";

const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    const rel = path.relative(root, p).split(path.sep).join("/");
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name) && !SKIP.some((r) => r.test(rel))) files.push(p);
  }
};
DIRS.forEach((d) => walk(path.join(root, d)));

const keys = new Map();
const unwrapped = [];
for (const f of files) {
  const src = ts.createSourceFile(f, fs.readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (n) => {
    let text = null;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) text = n.text;
    else if (ts.isJsxText(n)) text = n.text.trim();
    if (text && CYR.test(text)) {
      const at = path.relative(root, f) + ":" + (src.getLineAndCharacterOfPosition(n.getStart()).line + 1);
      if (!keys.has(text)) keys.set(text, at);
      if (ts.isJsxText(n)) unwrapped.push(`${at}: ${text}`);
    }
    // Template literal with Cyrillic means a piecewise phrase: translate it as a whole via t("… {x} …", { x }).
    if ((ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && CYR.test(n.text)) {
      unwrapped.push(`${path.relative(root, f)}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}: \`${n.text}\``);
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
}
const sorted = [...keys.keys()].sort();
fs.writeFileSync(path.join(root, I18N, "keys.json"), JSON.stringify(Object.fromEntries(sorted.map((k) => [k, keys.get(k)])), null, 2) + "\n");
let missing = 0;
// Placeholders {x} in a translation must match those in the key.
const vars = (s) =>
  [...s.matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join(",");
for (const l of LANGS) {
  const dict = JSON.parse(fs.readFileSync(path.join(root, I18N, `${l}.json`), "utf8"));
  const miss = sorted.filter((k) => !dict[k]);
  const badVars = sorted.filter((k) => dict[k] && vars(dict[k]) !== vars(k));
  if (badVars.length) console.log(`${l}: подстановки не совпадают: ${badVars.slice(0, 5).join(" | ")}`);
  missing += badVars.length;
  const extra = Object.keys(dict).filter((k) => !keys.has(k));
  missing += miss.length;
  console.log(`${l}: ${sorted.length - miss.length}/${sorted.length}` + (extra.length ? `, лишних ${extra.length}` : ""));
}
if (unwrapped.length) console.log(`без t(): ${unwrapped.length}\n  ${unwrapped.join("\n  ")}`);
console.log(`ключей: ${sorted.length}`);
if (process.argv.includes("--check") && (missing || unwrapped.length)) process.exit(1);
