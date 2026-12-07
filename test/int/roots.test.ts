import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { RootsManager } from "../../src/main/roots.js";
import { MAIN_INVOKE, validateInvoke } from "../../src/shared/ipc.js";

describe("открытые папки", () => {
  let home: string;
  let dir: string;
  let next: string | undefined;
  let allow: boolean;
  let confirmHome: boolean;
  let changes: number;
  let m: RootsManager;
  const acc = { tenant: "acme", userId: "user:42" };
  const make = () =>
    new RootsManager({
      dir,
      deny: { platform: process.platform, home },
      pickFolder: async () => next,
      confirmHome: async () => confirmHome,
      allowRoots: () => allow,
      onChange: () => void (changes += 1),
    });

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "mb-home-"));
    dir = mkdtempSync(join(tmpdir(), "mb-prof-"));
    for (const d of ["Документы", "Проекты", ".ssh"]) mkdirSync(join(home, d));
    allow = true;
    confirmHome = true;
    changes = 0;
    m = make();
    m.setAccount(acc);
  });

  it("workspace-roots: Перезапуск приложения; workspace-roots: Вход под другой учётной записью — открытие папки: путь только из системного диалога, список хранится по учётной записи", async () => {
    next = join(home, "Документы");
    const r = await m.pick();
    expect(r).toMatchObject({ kind: "added", root: { name: "Документы", path: next, available: true } });
    const again = make();
    again.setAccount(acc);
    expect(again.list().map((x) => x.path)).toEqual([next]);
    again.setAccount({ tenant: "acme", userId: "user:7" });
    expect(again.list()).toEqual([]);
    // renderer не может передать путь: у roots.pick нет аргументов, лишние поля отклоняются.
    expect(() => validateInvoke(MAIN_INVOKE, "roots.pick", [{ path: "/etc" }])).toThrow();
  });

  it("workspace-roots: Закрытие папки — исчезает из действующих", async () => {
    next = join(home, "Документы");
    const r = await m.pick();
    if (r.kind !== "added") throw new Error("not added");
    expect(m.close(r.root.id)).toBe(true);
    expect(m.effective()).toEqual([]);
  });

  it("workspace-roots: Папка стала недоступной — исключается из roots", async () => {
    next = join(home, "Проекты");
    await m.pick();
    rmSync(next, { recursive: true });
    expect(m.list()[0]?.available).toBe(false);
    expect(m.effective()).toEqual([]);
  });

  it("workspace-roots: Выбран каталог из закрытого списка — открыть нельзя; домашняя папка целиком — с предупреждением", async () => {
    next = join(home, ".ssh");
    expect(await m.pick()).toEqual({ kind: "denied", category: "keys" });
    next = home;
    confirmHome = false;
    expect(await m.pick()).toEqual({ kind: "cancelled" });
    confirmHome = true;
    expect(await m.pick()).toMatchObject({ kind: "added", warnHome: true });
  });

  it("device-policy: Роль без права на папки; device-policy: Право отозвано при открытых папках; device-policy: Право возвращено — allowRoots запрещён — открыть нельзя, действующих папок нет; возврат права восстанавливает список", async () => {
    next = join(home, "Документы");
    await m.pick();
    allow = false;
    expect(await m.pick()).toEqual({ kind: "policy" });
    expect(m.effective()).toEqual([]);
    allow = true;
    expect(m.effective().map((r) => r.path)).toEqual([next]);
  });

  it("local-access-security: Пользователь приостановил доступ к файлам — выключатель доступа к файлам — действующих папок нет, список сохранён", async () => {
    next = join(home, "Документы");
    await m.pick();
    m.setFilesEnabled(false);
    expect(m.effective()).toEqual([]);
    expect(m.list()).toHaveLength(1);
    const again = make();
    again.setAccount(acc);
    expect(again.filesEnabled).toBe(false);
  });
});
