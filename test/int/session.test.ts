import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CortexApi } from "../../src/main/session/cortex-api.js";
import { LoginError, OidcLogin } from "../../src/main/session/oidc.js";
import { encryptedFileSecretStore, memorySecretStore, type Cipher, type SecretStore } from "../../src/main/session/secret-store.js";
import { SessionManager } from "../../src/main/session/session-manager.js";
import { startMockCortex, type MockCortex } from "../mocks/mock-cortex.js";

/** Cipher instead of safeStorage: the "OS" key lives outside the profile directory. */
const testCipher = (key = randomBytes(32)): Cipher => ({
  encrypt(plain) {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv);
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]);
  },
  decrypt(data) {
    const d = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    d.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([d.update(data.subarray(28)), d.final()]).toString("utf8");
  },
});

describe("сессия: вход, хранение токена, устройство и политика", () => {
  let cortex: MockCortex;
  let profile: string;
  let cipher: Cipher;
  let browserOpened: string[];

  const make = (o: { secrets?: SecretStore; deviceIds?: SecretStore; browser?: "follow" | "close" } = {}) => {
    const api = new CortexApi(cortex.url);
    const oidc: OidcLogin = new OidcLogin({
      cortexUrl: cortex.url,
      timeoutMs: 1_000,
      uiLocale: () => "ar",
      // System browser: completes SSO and returns the megabrain://auth/callback link to the app.
      openBrowser: async (url) => {
        browserOpened.push(url);
        if (o.browser === "close") return; // user closed the login window
        const res = await fetch(url, { redirect: "manual" });
        oidc.deliver(res.headers.get("location") as string);
      },
    });
    const secrets = o.secrets ?? encryptedFileSecretStore(join(profile, "secrets"), cipher);
    return new SessionManager({ secrets, deviceIds: o.deviceIds ?? secrets, cortex: api, oidc, device: { name: "Ноутбук", platform: "linux" } });
  };

  beforeEach(async () => {
    cortex = await startMockCortex();
    profile = mkdtempSync(join(tmpdir(), "mb-profile-"));
    cipher = testCipher();
    browserOpened = [];
  });
  afterEach(async () => cortex.close());

  it("gateway-connection: Первый запуск без сессии — открывается вход через SSO, после входа сессия есть", async () => {
    const s = make();
    expect(await s.restore()).toBe(false);
    await s.login();
    expect(browserOpened[0]).toMatch(/\/oauth\/authorize\?.*code_challenge_method=S256/);
    expect(browserOpened[0]).toContain("redirect_uri=megabrain%3A%2F%2Fauth%2Fcallback");
    // Cortex login page uses the app language.
    expect(browserOpened[0]).toContain("ui_locales=ar");
    expect(s.snapshot()).toMatchObject({ state: "signed_in", account: { userId: "user:42", tenant: "acme" } });
    expect(s.token).toMatch(/^sess-/);
  });

  it("gateway-connection: Вход отменён или отклонён — экран входа с причиной, токена нет", async () => {
    cortex.nextLogin = { deny: "Пользователь заблокирован в SSO" };
    const s = make();
    await expect(s.login()).rejects.toMatchObject({ kind: "denied" });
    expect(s.snapshot()).toMatchObject({ state: "signed_out", reason: { kind: "denied", message: "Пользователь заблокирован в SSO" } });
    expect(s.token).toBeUndefined();

    const closed = make({ browser: "close" });
    await expect(closed.login()).rejects.toBeInstanceOf(LoginError);
    expect(closed.snapshot()).toMatchObject({ state: "signed_out", reason: { kind: "cancelled" } });
    expect(cortex.requests.some((r) => r.path === "/api/v1/me/devices")).toBe(false);
  });

  it("gateway-connection: Повторный запуск — сохранённый токен, без повторного входа", async () => {
    await make().login();
    const opened = browserOpened.length;
    const again = make();
    expect(await again.restore()).toBe(true);
    expect(browserOpened.length).toBe(opened);
    expect(again.snapshot().state).toBe("signed_in");
  });

  it("gateway-connection: Выход из учётной записи — токен удалён из хранилища ключей", async () => {
    const s = make();
    await s.login();
    await s.logout();
    expect(s.token).toBeUndefined();
    expect(await make().restore()).toBe(false);
  });

  it("gateway-connection: Хранилище ключей недоступно — токен не сохраняется нигде, вход при каждом запуске", async () => {
    const s = make({ secrets: memorySecretStore() });
    await s.login();
    expect(s.snapshot().ephemeral).toBe(true);
    expect(readdirSync(profile)).toEqual([]);
    expect(await make({ secrets: memorySecretStore() }).restore()).toBe(false);
  });

  it("безопасность: поиск токена в файлах профиля ничего не находит", async () => {
    const s = make();
    await s.login();
    const token = s.token as string;
    const files = readdirSync(join(profile, "secrets"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const data = readFileSync(join(profile, "secrets", f));
      expect(data.includes(Buffer.from(token))).toBe(false);
      expect(data.includes(Buffer.from("user:42"))).toBe(false);
    }
  });

  it("gateway-connection: Идентификатор устройства постоянен — тот же deviceId после перезапуска и нового входа", async () => {
    const s = make();
    await s.login();
    const id = s.snapshot().deviceId;
    await s.logout();
    await s.login();
    expect(s.snapshot().deviceId).toBe(id);
    const restarted = make();
    await restarted.restore();
    expect(restarted.snapshot().deviceId).toBe(id);
    expect(cortex.sessions.get(s.token as string)?.deviceId).toBe(id);
  });

  it("device-policy: Первый вход на новой установке — устройство зарегистрировано, токен несёт device_id этой установки", async () => {
    const s = make();
    await s.login();
    const deviceId = s.snapshot().deviceId as string;
    expect(cortex.devices.get(deviceId)).toMatchObject({ userId: "user:42", name: "Ноутбук", platform: "linux", status: "active" });
    expect(cortex.sessions.get(s.token as string)).toEqual({ userId: "user:42", deviceId });
  });

  it("device-policy: Повторный вход того же пользователя — без второго устройства", async () => {
    const s = make();
    await s.login();
    await s.logout();
    await s.login();
    expect(cortex.devices.size).toBe(1);
    expect([...cortex.devices.values()][0]?.registrations).toBe(2);
  });

  it("device-policy: На установке входит другой пользователь — новый deviceId", async () => {
    const s = make();
    await s.login();
    const first = s.snapshot().deviceId;
    await s.logout();
    cortex.nextLogin = { userId: "user:7" };
    await s.login();
    expect(s.snapshot().deviceId).not.toBe(first);
    expect(s.snapshot().account?.userId).toBe("user:7");
    expect(cortex.devices.size).toBe(2);
  });

  it("device-policy: Cortex отклонил регистрацию — устройство отозвано, токена нет, причина — нужен администратор", async () => {
    const s = make();
    await s.login();
    const id = s.snapshot().deviceId as string;
    await s.logout();
    cortex.revokeDevice(id);
    await expect(s.login()).rejects.toMatchObject({ kind: "device_revoked" });
    expect(s.token).toBeUndefined();
    expect(s.snapshot().reason?.message).toMatch(/администратор/);
  });

  it("device-policy: Политика получена при входе — allowRoots, allowWrite и uploadFileTypes из cortex", async () => {
    const s = make();
    await s.login();
    expect(s.snapshot().policy).toEqual({ allowRoots: true, allowWrite: false, uploadFileTypes: ["pdf", "docx", "xlsx", "txt"] });
  });

  it("device-policy: Политика изменилась — после обновления токена действует новая", async () => {
    const s = make();
    await s.login();
    (cortex.users.get("user:42") as { policy: unknown }).policy = { allowRoots: false, allowWrite: false, uploadFileTypes: [] };
    await s.refresh();
    expect(s.snapshot().policy?.allowRoots).toBe(false);
  });

  it("device-policy: Политику получить не удалось — cortex недоступен, сохранённой политики нет: сессия без политики", async () => {
    await make().login();
    cortex.down = true;
    const s = make();
    expect(await s.restore()).toBe(true);
    expect(s.snapshot().state).toBe("signed_in");
    expect(s.snapshot().policy).toBeUndefined();
  });

  it("device-policy: Cortex недоступен, политика сохранена — продолжает действовать последняя полученная", async () => {
    const s = make();
    await s.login();
    cortex.down = true;
    await expect(s.refresh()).rejects.toBeDefined();
    expect(s.snapshot().policy?.allowRoots).toBe(true);
    expect(s.snapshot().state).toBe("signed_in");
  });

  it("недействительная сессия от шлюза — токен удалён, причина для экрана входа", async () => {
    const s = make();
    await s.login();
    await s.invalidate("revoked");
    expect(s.token).toBeUndefined();
    expect(await make().restore()).toBe(false);
    expect(s.snapshot()).toMatchObject({ state: "signed_out", reason: { kind: "revoked" } });
  });
});
