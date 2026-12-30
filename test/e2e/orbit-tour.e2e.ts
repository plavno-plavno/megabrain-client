import { expect, test } from "@playwright/test";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchApp } from "./app.js";
import { startMockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway } from "../mocks/mock-gateway.js";

test("Orbit training keeps the workspace draft and uses only local examples", async () => {
  const gw = await startMockGateway();
  gw.configureConversations({ currentId: "conv-default", conversations: [] });
  const cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);
  const ca = join(mkdtempSync(join(tmpdir(), "orbit-")), "ca.pem");
  writeFileSync(ca, gw.ca);
  const { app, page } = await launchApp({ MB_CORTEX_URL: cortex.url, MB_GATEWAY_URL: gw.url, MB_GATEWAY_CA_FILE: ca, MB_E2E_BROWSER: "follow" });
  try {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const ui = (id: string) => page.getByTestId(id);
    const tour = ui("orbit-tour");
    const choose = async (...actions: string[]) => {
      for (const action of actions) await tour.locator('[data-tour-action="' + action + '"]').click();
    };
    await ui("login-button").click();
    await expect(ui("connection")).toHaveAttribute("data-state", "online");
    await expect(ui("tour-invite")).toBeVisible();
    await ui("input").fill("Мой черновик");
    const first = gw.received.length;
    await ui("tour-start").click();
    await expect(ui("input")).toBeHidden();
    await choose("choosePrompt", "sendExample", "openSpace", "openThread", "tryAgain");
    await expect(tour).toHaveAttribute("data-scene", "messages");
    await choose("findReschedule", "openFiles", "openPlan");
    const preview = tour.getByTestId("file-preview-pane");
    await expect(preview).toBeVisible();
    await expect.poll(async () => {
      const pane = (await preview.boundingBox())!;
      const split = (await ui("tour-split").boundingBox())!;
      return Math.abs(pane.width / split.width - 0.6) < 0.01 && Math.abs(pane.x + pane.width - split.x - split.width) < 2;
    }).toBe(true);
    await expect(tour.getByRole("dialog")).toHaveCount(0);
    await choose("chooseGuests", "closePlan", "openContexts", "newContext", "createContext", "addThread");
    await page.keyboard.press("Escape");
    await expect(ui("input")).toHaveValue("Мой черновик");
    await expect(ui("tour-invite")).toHaveCount(0);
    await ui("tour-nav").click();
    await expect(tour).toHaveAttribute("data-scene", "threadOnly");
    await choose("addFile", "openDialog", "openPicker", "selectContext", "attachContext", "requestDraft", "tryAgain");
    await expect(tour).toHaveAttribute("data-scene", "date");
    await choose("chooseFriday", "openDraft");
    await expect(preview).toContainText("в пятницу в 15:00");
    await choose("finish");
    await expect(ui("input")).toHaveValue("Мой черновик");
    await expect(ui("tour-invite")).toHaveCount(0);
    expect(gw.received.slice(first).filter(({message}) =>
      /^(chat\.send|user\.message|message\.send|space\..*(write|create|upload|share)|thread\..*send|context\..*(create|share))$/.test(message.type) ||
      JSON.stringify(message).includes("Орбит"))).toEqual([]);
    await page.reload();
    await expect(ui("connection")).toHaveAttribute("data-state", "online");
    await ui("tour-nav").click();
    await expect(tour).toHaveAttribute("data-scene", "prompt");
    await ui("tour-exit").click();
    await expect(tour).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
    await cortex.close();
    await gw.close();
  }
});
