import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";

export interface LaunchedApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
}

/** Запуск собранного приложения (`pnpm build`) с отдельным профилем. */
export async function launchApp(env: Record<string, string> = {}, userData = mkdtempSync(join(tmpdir(), "mb-e2e-"))): Promise<LaunchedApp> {
  const app = await electron.launch({
    // Язык ОС — русский: до входа клиент берёт язык ОС, а тесты сверяют русские строки.
    args: [".", "--lang=ru"],
    env: {
      ...process.env,
      MB_E2E: "1",
      MB_USER_DATA: userData,
      // Машины разработчиков с Ubuntu 24 не дают песочнице Chromium user namespaces без setuid chrome-sandbox.
      ...(process.env.MB_KEEP_OS_SANDBOX ? {} : { ELECTRON_DISABLE_SANDBOX: "1" }),
      ...env,
    } as Record<string, string>,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  return { app, page, userData };
}
