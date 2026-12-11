import { expect, test } from "@playwright/test";
import { launchApp, type LaunchedApp } from "./app.js";

let t: LaunchedApp;
test.beforeAll(async () => {
  t = await launchApp();
  // External browser links are intercepted so the test does not open a browser.
  await t.app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __opened?: string[] }).__opened = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
});
test.afterAll(async () => t?.app.close());

test("каркас: окно открывается на интерфейсе приложения по собственной схеме", async () => {
  expect(t.page.url()).toBe("app://ui/");
  await expect(t.page.locator("main")).toBeVisible();
});

test("каркас (1.1a): строгая CSP — страница загружена, посторонний inline-скрипт не выполняется", async () => {
  const blocked = await t.page.evaluate(
    () =>
      new Promise<{ ran: boolean; violated: boolean }>((resolve) => {
        let violated = false;
        document.addEventListener("securitypolicyviolation", () => (violated = true), { once: true });
        const s = document.createElement("script");
        s.textContent = "window.__injected = true";
        document.body.appendChild(s);
        setTimeout(() => resolve({ ran: (window as { __injected?: boolean }).__injected === true, violated }), 200);
      }),
  );
  expect(blocked).toEqual({ ran: false, violated: true });
  const csp = await t.page.evaluate(async () => (await fetch(location.href)).headers.get("content-security-policy"));
  expect(csp).toContain("script-src 'self' 'sha256-");
  expect(csp).not.toContain("unsafe-inline");
  expect(csp).not.toContain("unsafe-eval");
});

test("каркас (1.3): три процесса — main, renderer и служебный исполнитель; ping между main и исполнителем", async () => {
  const types = await t.app.evaluate(({ app }) => app.getAppMetrics().map((m) => m.type));
  expect(types).toContain("Browser");
  expect(types).toContain("Tab");
  expect(types).toContain("Utility");
  const pong = await t.app.evaluate(async () => {
    const mb = (globalThis as { __mb?: { executor: { request(m: object): Promise<{ kind: string; pid: number }> } } }).__mb;
    return mb?.executor.request({ kind: "ping" });
  });
  expect(pong?.kind).toBe("pong");
  expect(pong?.pid).toBeGreaterThan(0);
});

test("local-access-security: Интерфейс запрашивает токен — require и process недоступны, в API нет токена и чтения файлов", async () => {
  const r = await t.page.evaluate(() => ({
    require: typeof (window as { require?: unknown }).require,
    process: typeof (window as { process?: unknown }).process,
    api: Object.keys((window as unknown as { megabrain: object }).megabrain).sort(),
  }));
  expect(r.require).toBe("undefined");
  expect(r.process).toBe("undefined");
  expect(r.api.some((k) => /token|readFile|fs|exec|send(?!Message)/i.test(k))).toBe(false);
});

test("local-access-security: Переход на внешнюю страницу — переход блокируется, окно остаётся на своём интерфейсе", async () => {
  // Clicking an external link: window stays open, link is sent to the system browser.
  await t.page.evaluate(() => {
    const a = document.createElement("a");
    a.href = "https://example.com/link";
    a.textContent = "внешняя ссылка";
    a.id = "ext";
    document.body.appendChild(a);
  });
  // Click via DOM: Playwright waits indefinitely for a cancelled navigation if clicked with its method.
  await t.page.evaluate(() => (document.getElementById("ext") as HTMLAnchorElement).click());
  await t.page.waitForTimeout(300);
  expect(t.page.url()).toBe("app://ui/");
  await t.page.evaluate(() => {
    location.href = "https://example.com/phish";
  });
  await t.page.waitForTimeout(500);
  expect(t.page.url()).toBe("app://ui/");
  await t.page.evaluate(() => window.open("https://example.com/popup"));
  await t.page.waitForTimeout(300);
  expect(t.app.windows()).toHaveLength(1);
  const opened = await t.app.evaluate(() => (globalThis as { __opened?: string[] }).__opened ?? []);
  expect(opened).toEqual(expect.arrayContaining(["https://example.com/popup", "https://example.com/link"]));
});
