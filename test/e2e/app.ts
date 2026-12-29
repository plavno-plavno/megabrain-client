import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, type ElectronApplication, type Page } from "@playwright/test";

export interface LaunchedApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly userData: string;
}

/** Launch the built application (`pnpm build`) with an isolated profile. */
export async function launchApp(env: Record<string, string> = {}, userData = mkdtempSync(join(tmpdir(), "mb-e2e-"))): Promise<LaunchedApp> {
  const headlessOzone =
    process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY
      ? ["--ozone-platform=headless", "--disable-gpu", "--screen-info={1280x800}"]
      : [];
  // These fixtures assert Russian copy before sign-in. Keep any language saved by a previous launch.
  const preference = join(userData, "language.json");
  if (!existsSync(preference)) writeFileSync(preference, JSON.stringify({ language: "ru" }));
  const app = await electron.launch({
    args: [".", "--lang=ru", ...headlessOzone],
    env: {
      ...process.env,
      MB_E2E: "1",
      MB_USER_DATA: userData,
      // Ubuntu 24 dev machines disallow Chromium sandbox user namespaces without setuid chrome-sandbox.
      ...(process.env.MB_KEEP_OS_SANDBOX ? {} : { ELECTRON_DISABLE_SANDBOX: "1" }),
      ...env,
    } as Record<string, string>,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  return { app, page, userData };
}
