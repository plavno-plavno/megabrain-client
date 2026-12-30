import { describe, expect, it } from "vitest";
import { CortexApi, CortexError } from "./cortex-api.js";

// Notification wizard (cortex change notification-setup-wizard, task 4.1): endpoints and fields — docs/cortex-api.md.
const settings = { email: "u@example.com", phone: null, channel: "email", whatsappAvailable: false, mailbox: null, mailProviders: ["google"] };

function api(reply: (url: string, init: RequestInit) => { status: number; body?: unknown }) {
  const calls: { url: string; method: string; body: unknown; auth: string | null }[] = [];
  const f = (async (u: URL, init: RequestInit) => {
    calls.push({
      url: u.pathname,
      method: init.method ?? "GET",
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init.headers).get("authorization"),
    });
    const r = reply(u.pathname, init);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { cortex: new CortexApi("http://cortex.test", f), calls };
}

describe("CortexApi: мастер уведомлений", () => {
  it("канал сохраняется без номера: номер меняется только через подтверждение", async () => {
    const { cortex, calls } = api(() => ({ status: 200, body: settings }));
    await cortex.saveNotifications("t", { channel: "email" });
    expect(calls[0]).toMatchObject({ url: "/api/v1/me/notifications", method: "PUT", body: { channel: "email" }, auth: "Bearer t" });
  });

  it("старый ответ cortex без новых полей разбирается со значениями по умолчанию", async () => {
    const { cortex } = api(() => ({ status: 200, body: { email: null, phone: null, channel: "email" } }));
    expect(await cortex.getNotifications("t")).toEqual({ email: null, phone: null, channel: "email", whatsappAvailable: false, mailbox: null, mailProviders: [] });
  });

  it("подключение ящика возвращает адрес входа; отключение (204) перечитывает настройки", async () => {
    const { cortex, calls } = api((url, init) =>
      url.endsWith("/start")
        ? { status: 200, body: { url: "https://accounts.google.com/o/oauth2/v2/auth?x=1" } }
        : init.method === "DELETE"
          ? { status: 204 }
          : { status: 200, body: settings },
    );
    expect((await cortex.startMailbox("t", "google")).url).toContain("accounts.google.com");
    expect((await cortex.disconnectMailbox("t")).mailProviders).toEqual(["google"]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/v1/me/mailbox/google/start", "DELETE /api/v1/me/mailbox", "GET /api/v1/me/notifications"]);
  });

  it("неверный код: ошибка несёт число оставшихся попыток", async () => {
    const { cortex, calls } = api(() => ({ status: 422, body: { code: "wrong_code", message: "wrong code", attemptsLeft: 3 } }));
    const err = await cortex.confirmPhone("t", "vid", "000000").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CortexError);
    expect(err).toMatchObject({ code: "wrong_code", attemptsLeft: 3 });
    expect(calls[0]?.body).toEqual({ verificationId: "vid", code: "000000" });
  });

  it("запрос кода и пробное уведомление", async () => {
    const { cortex, calls } = api((url) =>
      url.endsWith("/verification") ? { status: 201, body: { verificationId: "v", expiresAt: "2026-12-08T00:10:00Z" } } : { status: 202, body: { queued: true } },
    );
    expect(await cortex.startPhoneVerification("t", "+48512345678")).toEqual({ verificationId: "v", expiresAt: "2026-12-08T00:10:00Z" });
    expect(await cortex.requestTestNotification("t")).toEqual({ queued: true });
    expect(calls.map((c) => c.url)).toEqual(["/api/v1/me/phone/verification", "/api/v1/me/notifications/test"]);
  });

  it("язык интерфейса: код из профиля пользователя", async () => {
    const { cortex, calls } = api(() => ({ status: 200, body: { language: "ar", languages: ["ru", "en", "de", "es", "sv", "fi", "pl", "ar", "ur"], rtl: ["ar", "ur"] } }));
    expect((await cortex.getSettings("t")).language).toBe("ar");
    expect(calls[0]).toMatchObject({ url: "/api/v1/me/settings", method: "GET", auth: "Bearer t" });
    expect((await cortex.setLanguage("t", "ar")).language).toBe("ar");
    expect(calls[1]).toEqual({ url: "/api/v1/me/settings", method: "PUT", auth: "Bearer t", body: { language: "ar" } });
  });

  it("quota-indicator-ui: Успешная загрузка снимка квот", async () => {
    const snapshot = {
      sessionWindowHours: 5,
      timezone: "Europe/Moscow",
      session: {
        window: "session",
        limit: 1_000_000,
        bonus: 0,
        effectiveLimit: 1_000_000,
        used: 650_000,
        remaining: 350_000,
        percent: 65,
        windowStart: "2026-12-13T10:00:00.000Z",
        resetsAt: "2026-12-13T15:00:00.000Z",
        exhausted: false,
      },
      weekly: {
        window: "weekly",
        limit: 10_000_000,
        bonus: 0,
        effectiveLimit: 10_000_000,
        used: 2_800_000,
        remaining: 7_200_000,
        percent: 28,
        windowStart: "2026-12-07T00:00:00.000Z",
        resetsAt: "2026-12-14T00:00:00.000Z",
        exhausted: false,
      },
      department: null,
      tenant: null,
      blocked: false,
      blockedBy: null,
    };
    const { cortex, calls } = api(() => ({ status: 200, body: snapshot }));
    expect(await cortex.getQuotas("tok-1")).toEqual(snapshot);
    expect(calls[0]).toMatchObject({ url: "/api/v1/me/quotas", method: "GET", auth: "Bearer tok-1" });
  });

  it("quota-indicator-ui: Недоступность эндпоинта квот на старом Cortex", async () => {
    const { cortex } = api(() => ({ status: 404, body: { code: "not_found", message: "Cannot GET /api/v1/me/quotas" } }));
    expect(await cortex.getQuotas("tok-1")).toBeNull();
  });
});

it("передаёт клиенту приглашение текущего участника и принимает прежние ответы без приглашений", async () => {
  const invitation = { id: 39, addedAt: "2026-12-30T10:00:00Z", inviter: "Дмитрий" };
  const { cortex } = api(() => ({ status: 200, body: { data: [
    { id: "spc_1", title: "Продажи", role: "viewer", invitation },
    { id: "spc_2", title: "Проект", role: "owner" },
  ] } }));
  const spaces = await cortex.listSpaces("token");
  expect(spaces[0]?.invitation).toEqual(invitation);
  expect(spaces[1]?.invitation).toBeUndefined();
});
