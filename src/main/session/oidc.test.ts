import { describe, expect, it, vi } from "vitest";
import { LoginError, OIDC_REDIRECT_URI, OidcLogin } from "./oidc.js";

/** Cortex `/oauth/handoff` stub: the result becomes available after `ready()`. */
function setup() {
  let result: Record<string, string> | undefined;
  const calls: { client_id: string; state: string }[] = [];
  let opened = "";
  const fetchMock = vi.fn(async (_url: URL | string, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body)) as { client_id: string; state: string };
    calls.push(b);
    if (!result) return new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 });
    const r = result;
    result = undefined;
    return new Response(JSON.stringify(r), { status: 200 });
  });
  const login = new OidcLogin({
    cortexUrl: "http://cortex.test",
    openBrowser: async (u) => void (opened = u),
    pollMs: 5,
    fetch: fetchMock as unknown as typeof fetch,
  });
  const state = () => new URL(opened).searchParams.get("state") as string;
  return { login, calls, state, ready: (r: (s: string) => Record<string, string>) => (result = r(state())), opened: () => opened };
}

describe("Возврат из браузера без ссылки приложения", () => {
  it("gateway-connection: Браузер не открыл приложение — код забирается опросом cortex по state", async () => {
    const t = setup();
    const p = t.login.begin();
    await vi.waitFor(() => expect(t.calls.length).toBeGreaterThan(1));
    expect(t.calls[0]).toEqual({ client_id: "megabrain-desktop", state: t.state() });
    t.ready((s) => ({ code: "c-1", state: s }));
    await expect(p).resolves.toMatchObject({ code: "c-1" });
    const n = t.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(t.calls.length).toBe(n); // polling stopped after sign-in
  });

  it("ответ с чужим state не принимается; отказ провайдера — ошибка входа", async () => {
    const t = setup();
    const p = t.login.begin();
    await vi.waitFor(() => expect(t.calls.length).toBeGreaterThan(0));
    t.ready(() => ({ code: "чужой", state: "other" }));
    await vi.waitFor(() => expect(t.calls.length).toBeGreaterThan(2));
    expect(t.login.inProgress).toBe(true);
    t.ready((s) => ({ error: "access_denied", error_description: "нет доступа", state: s }));
    await expect(p).rejects.toEqual(new LoginError("denied", "нет доступа"));
  });

  it("ссылка megabrain:// пришла первой — вход завершён ею, опрос прекращён", async () => {
    const t = setup();
    const p = t.login.begin();
    await vi.waitFor(() => expect(t.opened()).not.toBe(""));
    expect(t.login.deliver(`${OIDC_REDIRECT_URI}?code=c-2&state=${t.state()}`)).toBe(true);
    await expect(p).resolves.toMatchObject({ code: "c-2" });
    const n = t.calls.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(t.calls.length).toBe(n);
  });
});

it("отмена прерывает опрос, а поздний ответ и ошибка запуска старого браузера не влияют на повторный вход", async () => {
  let closeBrowser!: (error: Error) => void;
  const oldBrowser = new Promise<void>((_, reject) => { closeBrowser = reject; });
  let signal: AbortSignal | null | undefined;
  const login = new OidcLogin({
    cortexUrl: "https://cortex.test",
    openBrowser: vi.fn().mockReturnValueOnce(oldBrowser).mockResolvedValue(undefined),
    pollMs: 5,
    fetch: async (_, opts) => {
      signal = opts?.signal;
      return new Response("", { status: 400 });
    },
  });
  const first = login.begin();
  const old = new URL(login.pendingUrl!);
  expect(old.searchParams.has("code_verifier")).toBe(false);
  await vi.waitFor(() => expect(signal).toBeDefined());
  login.cancel();
  await expect(first).rejects.toMatchObject({ kind: "cancelled" });
  expect(signal?.aborted).toBe(true);
  expect(login.pendingUrl).toBeUndefined();
  const second = login.begin();
  const fresh = new URL(login.pendingUrl!);
  expect(fresh.searchParams.get("state")).not.toBe(old.searchParams.get("state"));
  closeBrowser(new Error("closed"));
  await Promise.resolve();
  expect(login.deliver(`${OIDC_REDIRECT_URI}?code=old&state=${old.searchParams.get("state")}`)).toBe(false);
  expect(login.deliver(`${OIDC_REDIRECT_URI}?code=new&state=${fresh.searchParams.get("state")}`)).toBe(true);
  await expect(second).resolves.toMatchObject({ code: "new" });
  expect(login.pendingUrl).toBeUndefined();
});

it("ошибка запуска браузера завершает ожидание", async () => {
  const login = new OidcLogin({ cortexUrl: "https://cortex.test", openBrowser: async () => { throw new Error("failed"); } });
  await expect(login.begin()).rejects.toMatchObject({ kind: "failed" });
  expect(login.inProgress).toBe(false);
});
