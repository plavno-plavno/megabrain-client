// Ключи переводов клиента: все строковые литералы с кириллицей в коде интерфейса (комментарии не считаются).
// `node scripts/i18n-keys.mjs` — список ключей в renderer/lib/i18n/keys.json и отчёт, каких переводов не хватает;
// `--check` — ненулевой выход, если в каком-то словаре нет ключа или кириллица в JSX осталась без t() (для CI).
// Словари общие для renderer и main (src/main/i18n.ts). Тексты для модели и сервера (результаты инструментов,
// конвейер устройства, протокол) не переводятся и сюда не попадают.
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
// renderer целиком и main/shared — строки, которые видит пользователь: уведомления ОС, системные диалоги,
// заголовки окон, причины выхода и ошибки, которые renderer показывает через t().
const DIRS = ["renderer/app", "renderer/components", "renderer/lib", "src/main", "src/shared"];
const SKIP = [
  /\.(test|e2e|int\.test)\.tsx?$/,
  // Конвейер устройства, исполнитель и шлюз: тексты уходят модели и серверу.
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
    // Шаблон с кириллицей — фраза, собранная по частям: её нужно перевести целиком через t("… {x} …", { x }).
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
// Подстановки {x} в переводе — те же, что в ключе.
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
