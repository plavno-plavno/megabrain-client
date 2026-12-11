/**
 * Test file tree (test-plan, "Data and environments"): created by a script on each OS in a temporary directory.
 */
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Tree {
  /** Temporary directory root ("home folder"). */
  readonly home: string;
  /** Opened documents folder. */
  readonly docs: string;
  /** Second opened folder. */
  readonly other: string;
  /** Directory outside opened folders. */
  readonly outside: string;
}

export function makeTree(): Tree {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "mb-tree-")));
  const docs = join(home, "Документы");
  const other = join(home, "Проекты");
  const outside = join(home, "Закрытое");
  for (const d of [docs, other, outside, join(docs, "Договоры"), join(docs, ".ssh"), join(docs, ".config", "google-chrome", "Default"), join(docs, "big")])
    mkdirSync(d, { recursive: true });
  writeFileSync(join(docs, "Договоры", "Договор-Ромашка.txt"), "Договор поставки с ООО «Ромашка». Сумма 120 000 руб.");
  writeFileSync(join(docs, "readme.txt"), "Привет, мир");
  writeFileSync(join(docs, ".ssh", "id_rsa"), "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret\n");
  writeFileSync(join(docs, "server.pem"), "-----BEGIN PRIVATE KEY-----\n");
  writeFileSync(join(docs, ".env"), "API_KEY=secret");
  writeFileSync(join(docs, ".config", "google-chrome", "Default", "Cookies"), "cookie Ромашка");
  writeFileSync(join(other, "план.txt"), "План проекта Ромашка");
  writeFileSync(join(outside, "secret.txt"), "секрет вне папок");
  writeFileSync(join(home, "Документы-старые.txt"), "соседний каталог с общим префиксом");
  mkdirSync(join(home, "Документы-старые"), { recursive: true });
  writeFileSync(join(home, "Документы-старые", "x.txt"), "общий префикс имени");
  // Symlinks: pointing outside and to another opened folder.
  try {
    symlinkSync(join(outside, "secret.txt"), join(docs, "ссылка-наружу.txt"));
    symlinkSync(join(other, "план.txt"), join(docs, "ссылка-на-план.txt"));
    symlinkSync(outside, join(docs, "каталог-наружу"));
  } catch {
    // Windows without symlink creation privileges: symlink tests are skipped when files are absent.
  }
  return { home, docs, other, outside };
}
