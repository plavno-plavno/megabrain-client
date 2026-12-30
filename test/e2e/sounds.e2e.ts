import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { startMockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway } from "../mocks/mock-gateway.js";
import { launchApp } from "./app.js";

test("sounds: play local audio on a final answer and distinct notices, with per-cue mute and preview", async () => {
  const gw = await startMockGateway();
  const cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);
  const ca = join(mkdtempSync(join(tmpdir(), "sound-test-")), "ca.pem");
  writeFileSync(ca, gw.ca);
  const { app, page } = await launchApp({ MB_CORTEX_URL: cortex.url, MB_GATEWAY_URL: gw.url, MB_GATEWAY_CA_FILE: ca, MB_E2E_BROWSER: "follow" });
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setAudioMuted(true));
    await page.getByTestId("login-button").click();
    await expect(page.getByTestId("connection")).toHaveAttribute("data-state", "online");
    await expect(page.getByTestId("notice-bell")).toBeAttached();
    await page.evaluate(() => {
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (this instanceof HTMLAudioElement) this.addEventListener("ended", () => {
          document.body.dataset.cues = (document.body.dataset.cues ?? "") + new URL(this.src).pathname;
        }, { once: true });
        return play.call(this);
      };
    });
    const cues = () => page.evaluate(() => document.body.dataset.cues ?? "");
    const msg = "/media/message.mp3";
    const notice = "/media/notice.mp3";
    const user = "user:42";
    gw.publish(user, { type: "assistant.delta", responseId: "answer", text: "Начало" });
    await expect(page.getByTestId("feed")).toContainText("Начало");
    gw.publish(user, { type: "assistant.message", responseId: "answer", text: "Готово" });
    await expect.poll(cues).toBe(msg);
    await page.getByTestId("user-settings").click();
    await page.getByTestId("sound-message").uncheck();
    await page.keyboard.press("Escape");
    await page.getByTestId("user-settings").click();
    await expect(page.getByTestId("sound-message")).not.toBeChecked();
    await expect(page.getByTestId("sound-notice")).toBeChecked();
    await page.getByTestId("play-message").click();
    await expect.poll(cues).toBe(msg + msg);
    await page.keyboard.press("Escape");
    gw.publish(user, { type: "notification", notificationId: "result", title: "Результат", body: "Готово" });
    await expect.poll(cues).toBe(msg + msg + notice);
    gw.publish(user, { type: "assistant.message", responseId: "muted", text: "Без звука" });
    await expect(page.getByTestId("feed")).toContainText("Без звука");
    await page.waitForTimeout(750);
    expect(await cues()).toBe(msg + msg + notice);
  } finally {
    await app.close();
    await gw.close();
    await cortex.close();
  }
});
