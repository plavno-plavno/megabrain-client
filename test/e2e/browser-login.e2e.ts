import { expect, test } from "@playwright/test";
import { launchApp } from "./app.js";
import { startMockCortex } from "../mocks/mock-cortex.js";

test("desktop sign-in can move to another browser or restart without accepting a cancelled callback", async () => {
  const cortex = await startMockCortex();
  const { app, page } = await launchApp({ MB_CORTEX_URL: cortex.url, MB_GATEWAY_URL: "ws://127.0.0.1:1" });
  try {
    // Keep the user's browser and clipboard untouched.
    await app.evaluate(({ shell, clipboard }) => {
      let copied = "";
      shell.openExternal = async () => {};
      clipboard.writeText = async (text) => { copied = text; };
      clipboard.readText = async () => copied;
    });
    const login = page.getByTestId("login-button");
    const copy = page.getByTestId("login-copy");
    const cancel = page.getByTestId("login-cancel");
    const copyLink = async () => {
      await login.click();
      await copy.click();
      await expect(copy).toHaveText("Скопировано");
      const link = new URL(await app.evaluate(({ clipboard }) => clipboard.readText()));
      expect(link.origin).toBe(cortex.url);
      expect(link.pathname).toBe("/oauth/authorize");
      return link;
    };
    const previous = await copyLink();
    await cancel.click();
    await expect(login).toBeEnabled();
    await expect(page.getByTestId("login-reason")).toHaveCount(0);
    await expect(copy).toHaveCount(0);
    const next = await copyLink();
    expect(next.searchParams.get("state")).not.toBe(previous.searchParams.get("state"));
    const complete = async (url: URL) => {
      const res = await fetch(url, { redirect: "manual" });
      await app.evaluate(({ app }, callback) => {
        app.emit("second-instance", {} as Electron.Event, [callback], "", {});
      }, res.headers.get("location")!);
    };
    await complete(previous);
    await expect(cancel).toBeVisible();
    await complete(next);
    await expect(page.getByTestId("login")).toHaveCount(0);
  } finally {
    await app.close();
    await cortex.close();
  }
});
