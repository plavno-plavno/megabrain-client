import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const script = new URL("./scenario-coverage.mjs", import.meta.url).pathname;

function project(testTitle: string | null, manual = ""): string {
  const root = mkdtempSync(join(tmpdir(), "cov-"));
  const change = join(root, "openspec", "changes", "c1");
  mkdirSync(join(change, "specs", "roots"), { recursive: true });
  writeFileSync(join(change, "specs", "roots", "spec.md"), "### Requirement: R\n#### Scenario: Открыта папка\n#### Scenario: Закрыта папка\n");
  writeFileSync(join(change, "test-plan.md"), `# Plan\n\n## Ручные проверки\n\n| Сценарий | Почему | Как |\n|---|---|---|\n${manual}\n\n## Другое\n`);
  mkdirSync(join(root, "src"), { recursive: true });
  if (testTitle) writeFileSync(join(root, "src", "a.test.ts"), `it("${testTitle}", () => {});\n`);
  return root;
}
const run = (root: string) => spawnSync(process.execPath, [script, "--list"], { env: { ...process.env, MB_ROOT: root, MB_CHANGE: "c1" }, encoding: "utf8" });

describe("проверка покрытия сценариев (1.4)", () => {
  it("сценарий без теста и без строки в ручных проверках роняет проверку", () => {
    const r = run(project("roots: Открыта папка — список обновлён"));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("roots: Закрыта папка");
  });

  it("все сценарии покрыты автотестами или ручными проверками — проверка проходит", () => {
    const r = run(project("roots: Открыта папка и Закрыта папка — список обновлён"));
    expect(r.status).toBe(0);
    const m = run(project("roots: Открыта папка", "| «Закрыта папка» (roots) | диалог ОС | вручную |"));
    expect(m.status).toBe(0);
  });

  it("название без capability не засчитывается", () => {
    expect(run(project("Открыта папка и Закрыта папка")).status).toBe(1);
  });
});
