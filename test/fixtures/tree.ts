/**
 * Дерево тестовых файлов (test-plan, «Данные и стенды»): создаётся скриптом на каждой ОС во временном каталоге.
 */
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Tree {
  /** Корень временного каталога («домашняя папка»). */
  readonly home: string;
  /** Открытая папка с документами. */
  readonly docs: string;
  /** Вторая открытая папка. */
  readonly other: string;
  /** Каталог вне открытых папок. */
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
  // Ссылки: наружу и в другую открытую папку.
  try {
    symlinkSync(join(outside, "secret.txt"), join(docs, "ссылка-наружу.txt"));
    symlinkSync(join(other, "план.txt"), join(docs, "ссылка-на-план.txt"));
    symlinkSync(outside, join(docs, "каталог-наружу"));
  } catch {
    // Windows без прав на создание ссылок: тесты ссылок пропускаются по отсутствию файлов.
  }
  return { home, docs, other, outside };
}
