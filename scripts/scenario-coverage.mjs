// Task 1.4: every change spec scenario has an automated test `<capability>: <scenario name>` or an entry in
// the "Manual checks" section of test-plan.md. A scenario missing both fails the check.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const CHANGE = process.env.MB_CHANGE ?? "stage-1-desktop-client";
const root = process.env.MB_ROOT ?? new URL("..", import.meta.url).pathname;
const changeDir = join(root, "openspec", "changes", CHANGE);
const norm = (s) => s.replace(/ё/g, "е").replace(/\s+/g, " ").trim().toLowerCase();

const files = [];
const walk = (d) => {
  for (const n of readdirSync(d)) {
    if (["node_modules", "dist", "release", ".next", "out", ".git"].includes(n)) continue;
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(test|e2e)\.(ts|tsx)$/.test(n)) files.push(p);
  }
};
for (const d of ["src", "renderer", "test", "scripts"]) {
  try {
    walk(join(root, d));
  } catch {
    // directory does not exist yet
  }
}

// Test names: strings in test(...)/it(...)/describe(...). A scenario is covered if the name includes
// "<capability>: " and the scenario itself (multiple scenarios in one test are separated by "and" or a comma).
const titles = [];
for (const f of files) {
  for (const m of readFileSync(f, "utf8").matchAll(/\b(?:it|test|describe)(?:\.\w+)?\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g)) titles.push(norm(m[2]));
}
const plan = readFileSync(join(changeDir, "test-plan.md"), "utf8");
const manualStart = plan.indexOf("## Ручные проверки");
const manualEnd = plan.indexOf("\n## ", manualStart + 5);
const manualRows = plan.slice(manualStart, manualEnd).split("\n").map(norm).filter((l) => l.startsWith("|"));

let total = 0;
const missing = [];
for (const cap of readdirSync(join(changeDir, "specs"))) {
  const spec = readFileSync(join(changeDir, "specs", cap, "spec.md"), "utf8");
  for (const m of spec.matchAll(/^#### Scenario: (.+)$/gm)) {
    total += 1;
    const name = norm(m[1]);
    const auto = titles.some((t) => t.includes(`${cap}: `) && t.includes(name));
    const manual = manualRows.some((r) => r.includes(`«${name}»`) && r.includes(`(${cap})`));
    if (!auto && !manual) missing.push(`${cap}: ${m[1]}`);
  }
}
console.log(`scenarios ${total}, covered ${total - missing.length}, uncovered ${missing.length}`);
if (process.argv.includes("--list")) for (const x of missing) console.log(`  - ${x}`);
if (missing.length > 0 && !process.argv.includes("--report")) process.exit(1);
