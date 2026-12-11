import { existsSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { makeTree, type Tree } from "../../../test/fixtures/tree.js";
import { denyCategory, deniedEntry, rootOpenCheck } from "./deny-list.js";
import { isInside, openVerified, PathError, resolveInRoots, type OpenRoot } from "./resolve.js";

let t: Tree;
let roots: OpenRoot[];
const deny = () => ({ deny: { platform: process.platform, home: t.home } });
const code = async (p: Promise<unknown>) =>
  (
    (await p.then(
      () => null,
      (e: unknown) => e,
    )) as PathError | null
  )?.code;

beforeEach(() => {
  t = makeTree();
  roots = [
    { id: "r1", path: t.docs },
    { id: "r2", path: t.other },
  ];
});

describe("проверка пути (7.1, 7.3)", () => {
  it("local-access-security: Выход через «..» — ошибка «вне открытых папок», ничего не читается", async () => {
    expect(await code(resolveInRoots(roots, "r1", "../Закрытое/secret.txt", deny()))).toBe("outside_roots");
    expect(await code(resolveInRoots(roots, "r1", "Договоры/../../Закрытое/secret.txt", deny()))).toBe("outside_roots");
  });

  it("local-access-security: Символическая ссылка наружу — ошибка «вне открытых папок»", async () => {
    if (!existsSync(join(t.docs, "ссылка-наружу.txt"))) return;
    expect(await code(resolveInRoots(roots, "r1", "ссылка-наружу.txt", deny()))).toBe("outside_roots");
    expect(await code(resolveInRoots(roots, "r1", "каталог-наружу/secret.txt", deny()))).toBe("outside_roots");
  });

  it("local-access-security: Ссылка внутри открытых папок — операция исполняется", async () => {
    if (!existsSync(join(t.docs, "ссылка-на-план.txt"))) return;
    const r = await resolveInRoots(roots, "r1", "ссылка-на-план.txt", deny());
    expect(r.real).toBe(join(t.other, "план.txt"));
  });

  it("local-access-security: Абсолютный путь вне открытых папок — ошибка без раскрытия, существует ли путь", async () => {
    const exists = await code(resolveInRoots(roots, "r1", join(t.outside, "secret.txt"), deny()));
    const missing = await code(resolveInRoots(roots, "r1", join(t.outside, "нет-такого.txt"), deny()));
    expect(exists).toBe("outside_roots");
    expect(missing).toBe(exists);
    expect(await code(resolveInRoots(roots, "r1", "/etc/passwd", deny()))).toBe("outside_roots");
    expect(await code(resolveInRoots(roots, "нет-папки", "readme.txt", deny()))).toBe("outside_roots");
  });

  it("граница компонента: соседний каталог с общим префиксом имени — не внутри", async () => {
    expect(isInside(t.docs, `${t.docs}-старые/x.txt`)).toBe(false);
    expect(await code(resolveInRoots(roots, "r1", "../Документы-старые/x.txt", deny()))).toBe("outside_roots");
  });

  it("NUL в пути и пути устройств Windows отклоняются", async () => {
    expect(await code(resolveInRoots(roots, "r1", "readme.txt\0.pdf", deny()))).toBe("outside_roots");
    expect(await code(resolveInRoots(roots, "r1", "readme.txt:secret", { deny: { platform: "win32", home: t.home } }))).toBe("outside_roots");
    expect(await code(resolveInRoots(roots, "r1", "\\\\server\\share\\x", { deny: { platform: "win32", home: t.home } }))).toBe("outside_roots");
  });

  it("local-access-security: Чтение ключа SSH внутри открытой папки — «доступ запрещён»", async () => {
    // The entire home directory is open.
    const home: OpenRoot[] = [{ id: "h", path: t.home }];
    expect(await code(resolveInRoots(home, "h", "Документы/.ssh/id_rsa", deny()))).toBe("denied_by_policy");
    expect(await code(resolveInRoots(roots, "r1", ".ssh/id_rsa", deny()))).toBe("denied_by_policy");
    expect(await code(resolveInRoots(roots, "r1", "server.pem", deny()))).toBe("denied_by_policy");
    expect(await code(resolveInRoots(roots, "r1", ".env", deny()))).toBe("denied_by_policy");
    expect(await code(resolveInRoots(roots, "r1", ".config/google-chrome/Default/Cookies", deny()))).toBe("denied_by_policy");
  });

  it("недоступная открытая папка — отдельная ошибка", async () => {
    rmSync(t.other, { recursive: true });
    expect(await code(resolveInRoots(roots, "r2", "план.txt", deny()))).toBe("root_unavailable");
  });

  it("гонка подмены ссылки между проверкой и чтением — чтение отклоняется", async () => {
    const r = await resolveInRoots(roots, "r1", "readme.txt", deny());
    const opts = {
      ...deny(),
      betweenCheckAndOpen: async () => {
        // An attacker swaps a verified file with a symlink pointing outside.
        unlinkSync(join(t.docs, "readme.txt"));
        symlinkSync(join(t.outside, "secret.txt"), join(t.docs, "readme.txt"));
      },
    };
    if (process.platform === "win32") return;
    expect(await code(openVerified(r, opts))).toBe("outside_roots");
  });

  it("проверенный файл открывается и читается", async () => {
    const r = await resolveInRoots(roots, "r1", "Договоры/Договор-Ромашка.txt", deny());
    const fh = await openVerified(r, deny());
    expect((await fh.readFile("utf8")).startsWith("Договор поставки")).toBe(true);
    await fh.close();
  });
});

describe("закрытый список (7.2)", () => {
  const linux = { platform: "linux" as const, home: "/home/u" };
  const mac = { platform: "darwin" as const, home: "/Users/u" };
  const win = { platform: "win32" as const, home: "C:\\Users\\u" };

  it("ключи: .ssh, .gnupg, id_*, *.pem, *.key", () => {
    for (const p of ["/home/u/.ssh/config", "/home/u/.gnupg/pubring.kbx", "/home/u/work/id_ed25519", "/home/u/work/cert.pem", "/home/u/work/server.key"])
      expect(denyCategory(p, linux)).toBe("keys");
    expect(denyCategory("/home/u/work/id_card.pdf", linux)).toBeNull();
  });

  it("учётные данные облаков и кластеров, .env", () => {
    for (const p of ["/home/u/.aws/credentials", "/home/u/.kube/config", "/home/u/.docker/config.json", "/home/u/app/.env", "/home/u/app/.env.local", "/home/u/.netrc"])
      expect(denyCategory(p, linux)).toBe("credentials");
  });

  it("хранилища паролей и связки ключей по ОС", () => {
    expect(denyCategory("/home/u/.password-store/bank.gpg", linux)).not.toBeNull();
    expect(denyCategory("/home/u/.local/share/keyrings/login.keyring", linux)).toBe("password_store");
    expect(denyCategory("/home/u/docs/Пароли.kdbx", linux)).toBe("password_store");
    expect(denyCategory("/Users/u/Library/Keychains/login.keychain-db", mac)).not.toBeNull();
    expect(denyCategory("C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Credentials\\x", win)).toBe("password_store");
    expect(denyCategory("C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Protect\\S-1", win)).toBe("password_store");
  });

  it("профили браузеров по ОС", () => {
    expect(denyCategory("/home/u/.config/google-chrome/Default/Cookies", linux)).toBe("browser_profile");
    expect(denyCategory("/home/u/.mozilla/firefox/abc.default/logins.json", linux)).toBe("browser_profile");
    expect(denyCategory("/Users/u/Library/Application Support/Google/Chrome/Default/Login Data", mac)).toBe("browser_profile");
    expect(denyCategory("/Users/u/Library/Safari/History.db", mac)).toBe("browser_profile");
    expect(denyCategory("C:\\Users\\u\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default", win)).not.toBeNull();
    expect(denyCategory("C:\\Users\\u\\AppData\\Local\\Google\\Chrome\\User Data\\Default", win)).toBe("browser_profile");
  });

  it("системные каталоги по ОС", () => {
    expect(denyCategory("/etc/passwd", linux)).toBe("system");
    expect(denyCategory("/", linux)).toBe("system");
    expect(denyCategory("/System/Library/x", mac)).toBe("system");
    expect(denyCategory("C:\\Windows\\System32\\config\\SAM", win)).toBe("system");
    expect(denyCategory("C:\\Program Files\\App\\x.ini", win)).toBe("system");
    expect(denyCategory("/home/u/Документы/отчёт.docx", linux)).toBeNull();
    expect(denyCategory("C:\\Users\\u\\Documents\\отчёт.docx", win)).toBeNull();
  });

  it("при обходе каталога запрещённые объекты отсеиваются по имени", () => {
    expect(deniedEntry("/home/u/docs", ".ssh", linux)).toBe(true);
    expect(deniedEntry("/home/u/docs", "отчёт.pdf", linux)).toBe(false);
  });

  it("workspace-roots: Выбран каталог ключей SSH — открыть нельзя; домашняя папка целиком — с предупреждением", () => {
    expect(rootOpenCheck("/home/u/.ssh", linux)).toEqual({ allowed: false, category: "keys" });
    expect(rootOpenCheck("/etc", linux)).toEqual({ allowed: false, category: "system" });
    expect(rootOpenCheck("C:\\Windows", win)).toEqual({ allowed: false, category: "system" });
    expect(rootOpenCheck("/home/u", linux)).toEqual({ allowed: true, warnHome: true });
    expect(rootOpenCheck("/home/u/Документы", linux)).toEqual({ allowed: true, warnHome: false });
  });
});
