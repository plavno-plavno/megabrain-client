import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { writeDocs } from "../../test/fixtures/docs.js";
import { makeTree, type Tree } from "../../test/fixtures/tree.js";
import { LIMITS, ToolError, TOOLS, uploadPrecheck, type ToolContext } from "./tools.js";

let t: Tree;
let ctx: ToolContext;
let storage: Server;
let storageUrl: string;
const uploads: { path: string; body: Buffer }[] = [];

beforeAll(async () => {
  storage = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      if (req.url?.includes("reject")) return res.writeHead(403).end();
      uploads.push({ path: req.url ?? "", body: Buffer.concat(chunks) });
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((r) => storage.listen(0, "127.0.0.1", r));
  storageUrl = `http://127.0.0.1:${(storage.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => storage.close(() => r())));

beforeEach(async () => {
  t = makeTree();
  await writeDocs(t.docs);
  uploads.length = 0;
  ctx = {
    roots: [
      { id: "r1", path: t.docs },
      { id: "r2", path: t.other },
    ],
    deny: { platform: process.platform, home: t.home },
    signal: new AbortController().signal,
    uploadFileTypes: ["pdf", "docx", "xlsx", "txt"],
  };
});

const err = async (p: Promise<unknown>) =>
  (
    (await p.then(
      () => null,
      (e: unknown) => e,
    )) as ToolError | null
  )?.code;
const upArgs = (path: string, extra: Record<string, unknown> = {}) => ({
  root: "r1",
  path,
  uploadUrl: `${storageUrl}/put/${encodeURIComponent(path)}`,
  targetPath: `inbox/${path}`,
  maxBytes: 10_000_000,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  ...extra,
});

describe("файловые инструменты исполнителя", () => {
  it("local-fs-tools: Список папки — содержимое — имена, типы, размеры; запрещённое скрыто", async () => {
    const r = (await TOOLS["fs.list"]({ root: "r1", path: "" }, ctx)) as { entries: { name: string; kind: string }[] };
    const names = r.entries.map((e) => e.name);
    expect(names).toContain("Договоры");
    expect(names).toContain("readme.txt");
    expect(names).not.toContain(".ssh");
    expect(names).not.toContain(".env");
    expect(names).not.toContain("server.pem");
    expect(r.entries.find((e) => e.name === "Договоры")?.kind).toBe("dir");
  });

  it("local-fs-tools: Свойства файла — тип, размер, время", async () => {
    const r = (await TOOLS["fs.stat"]({ root: "r1", path: "readme.txt" }, ctx)) as { kind: string; size: number };
    expect(r).toMatchObject({ kind: "file", size: Buffer.byteLength("Привет, мир") });
  });

  it("local-fs-tools: Поиск по содержимому; local-access-security: Поиск по папке с запрещёнными объектами — по имени и содержимому — без запрещённых объектов", async () => {
    const byName = (await TOOLS["fs.search"]({ root: "r1", path: "", query: "ромашка" }, ctx)) as { matches: { path: string }[] };
    expect(byName.matches.map((m) => m.path)).toEqual(["Договоры/Договор-Ромашка.txt"]);
    const byContent = (await TOOLS["fs.search"]({ root: "r1", path: "", query: "ромашка", content: true }, ctx)) as { matches: { path: string; snippet?: string }[] };
    const paths = byContent.matches.map((m) => m.path);
    expect(paths).toContain("Договоры/Договор-Ромашка.txt");
    expect(paths.some((p) => p.includes("google-chrome"))).toBe(false);
  });

  it("local-fs-tools: Совпадений слишком много — усечение с отметкой", async () => {
    for (let i = 0; i < 30; i += 1) writeFileSync(join(t.docs, "big", `отчёт-${i}.txt`), "x");
    const r = (await TOOLS["fs.search"]({ root: "r1", path: "big", query: "отчёт", limit: 10 }, ctx)) as { matches: unknown[]; truncated: boolean };
    expect(r.matches).toHaveLength(10);
    expect(r.truncated).toBe(true);
  });

  it("local-fs-tools: Небольшой текстовый файл — весь текст и чтение частями", async () => {
    const all = (await TOOLS["fs.read"]({ root: "r1", path: "readme.txt" }, ctx)) as { text: string; truncated: boolean; sha256: string };
    expect(all).toMatchObject({ text: "Привет, мир", truncated: false });
    expect(all.sha256).toBe(
      createHash("sha256")
        .update(readFileSync(join(t.docs, "readme.txt")))
        .digest("hex"),
    );
    const part = (await TOOLS["fs.read"]({ root: "r1", path: "readme.txt", offset: 8, length: 3 }, ctx)) as { text: string; total: number };
    expect(part).toMatchObject({ text: "мир", total: 11 });
  });

  it("local-fs-tools: Офисный документ или PDF — PDF, DOCX и XLSX — извлечённый текст", async () => {
    const pdf = (await TOOLS["fs.read"]({ root: "r1", path: "contract.pdf" }, ctx)) as { text: string };
    expect(pdf.text).toContain("Contract Romashka");
    const docx = (await TOOLS["fs.read"]({ root: "r1", path: "Договор.docx" }, ctx)) as { text: string };
    expect(docx.text).toContain("Договор с ООО Ромашка");
    const xlsx = (await TOOLS["fs.read"]({ root: "r1", path: "Остатки.xlsx" }, ctx)) as { text: string };
    expect(xlsx.text).toContain("Болт М8\t140");
  });

  it("local-fs-tools: Двоичный файл неподдерживаемого формата — и повреждённый документ — ошибка без падения исполнителя", async () => {
    expect(await err(TOOLS["fs.read"]({ root: "r1", path: "broken.pdf" }, ctx))).toBe("failed");
    expect(await err(TOOLS["fs.read"]({ root: "r1", path: "image.bin" }, ctx))).toBe("unsupported");
  });

  it("local-fs-tools: Запрещённое и внешнее — те же коды ошибок", async () => {
    expect(await err(TOOLS["fs.read"]({ root: "r1", path: ".ssh/id_rsa" }, ctx))).toBe("denied_by_policy");
    expect(await err(TOOLS["fs.read"]({ root: "r1", path: "../Закрытое/secret.txt" }, ctx))).toBe("outside_roots");
    expect(await err(TOOLS["fs.read"]({ root: "r1", path: "нет.txt" }, ctx))).toBe("not_found");
  });

  it("file-upload: Отправка файла — содержимое и хэш совпадают", async () => {
    const r = (await TOOLS["fs.upload"](upArgs("contract.pdf"), ctx)) as { size: number; sha256: string };
    const original = readFileSync(join(t.docs, "contract.pdf"));
    expect(uploads[0]?.body.equals(original)).toBe(true);
    expect(r).toEqual({ size: original.length, sha256: createHash("sha256").update(original).digest("hex") });
  });

  it("file-upload: Тип файла не разрешён политикой — отказ до согласования, файл не открывается", async () => {
    writeFileSync(join(t.docs, "архив.zip"), "PK");
    expect(await err(uploadPrecheck(upArgs("архив.zip"), ctx))).toBe("denied_by_policy");
    expect(uploads).toHaveLength(0);
  });

  it("file-upload: Исполняемый файл под видом документа — отказ, ни один байт не передан", async () => {
    expect(await err(TOOLS["fs.upload"](upArgs("invoice.pdf"), ctx))).toBe("denied_by_policy");
    expect(uploads).toHaveLength(0);
  });

  it("file-upload: Файл больше допустимого — отказ", async () => {
    expect(await err(uploadPrecheck(upArgs("contract.pdf", { maxBytes: 10 }), ctx))).toBe("too_large");
  });

  it("file-upload: Ссылка для загрузки истекла или хранилище отказало", async () => {
    expect(await err(uploadPrecheck(upArgs("contract.pdf", { expiresAt: new Date(Date.now() - 1000).toISOString() }), ctx))).toBe("failed");
    expect(await err(TOOLS["fs.upload"](upArgs("contract.pdf", { uploadUrl: `${storageUrl}/reject` }), ctx))).toBe("failed");
  });

  it("некорректные аргументы отклоняются схемой", async () => {
    await expect(TOOLS["fs.read"]({ root: "r1" }, ctx)).rejects.toBeDefined();
  });

  it("local-fs-tools: Очень большая папка — больше предела — постраничная выдача с позицией продолжения", async () => {
    for (let i = 0; i < LIMITS.listPage + 5; i += 1) writeFileSync(join(t.docs, "big", `f-${String(i).padStart(5, "0")}.txt`), "");
    const p1 = (await TOOLS["fs.list"]({ root: "r1", path: "big" }, ctx)) as { entries: unknown[]; nextPage?: string };
    expect(p1.entries).toHaveLength(LIMITS.listPage);
    expect(p1.nextPage).toBe(String(LIMITS.listPage));
    const p2 = (await TOOLS["fs.list"]({ root: "r1", path: "big", page: p1.nextPage }, ctx)) as { entries: unknown[]; nextPage?: string };
    expect(p2.entries).toHaveLength(5);
    expect(p2.nextPage).toBeUndefined();
  });

  it("local-fs-tools: Поиск прерван по времени — прерывание — возвращается найденное с отметкой усечения", async () => {
    const ac = new AbortController();
    ac.abort();
    const r = (await TOOLS["fs.search"]({ root: "r1", path: "", query: "txt" }, { ...ctx, signal: ac.signal })) as { truncated: boolean };
    expect(r.truncated).toBe(true);
  });

  it("local-fs-tools: Файл больше предела — большой файл — предел ответа и позиция продолжения", async () => {
    writeFileSync(join(t.docs, "big", "long.txt"), "а".repeat(LIMITS.readChars + 100));
    const r1 = (await TOOLS["fs.read"]({ root: "r1", path: "big/long.txt" }, ctx)) as { text: string; truncated: boolean; total: number };
    expect(r1.text).toHaveLength(LIMITS.readChars);
    expect(r1).toMatchObject({ truncated: true, total: LIMITS.readChars + 100 });
    const r2 = (await TOOLS["fs.read"]({ root: "r1", path: "big/long.txt", offset: LIMITS.readChars }, ctx)) as { text: string; truncated: boolean };
    expect(r2).toMatchObject({ text: "а".repeat(100), truncated: false });
  });

  it("device-policy: Политика разрешает всё — все типы — закрытый список всё равно действует (чтение и отправка)", async () => {
    const all = { ...ctx, uploadFileTypes: ["*"] };
    expect(await err(TOOLS["fs.read"]({ root: "r1", path: ".env" }, all))).toBe("denied_by_policy");
    expect(await err(uploadPrecheck(upArgs("server.pem"), all))).toBe("denied_by_policy");
    expect(await err(TOOLS["fs.upload"](upArgs(".ssh/id_rsa"), all))).toBe("denied_by_policy");
    expect(uploads).toHaveLength(0);
  });
});
