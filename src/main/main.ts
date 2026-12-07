import { join } from "node:path";
import { app, BrowserWindow, ipcMain, protocol } from "electron";
import { MAIN_INVOKE, validateInvoke, type MainChannel } from "../shared/ipc.js";
import { APP_HOST, APP_ORIGIN, APP_SCHEME, staticSite } from "./app-protocol.js";
import { ExecutorHost } from "./executor-host.js";
import { createSecureWindow, openExternalSafe } from "./window.js";

if (process.env.MB_USER_DATA) app.setPath("userData", process.env.MB_USER_DATA);
app.enableSandbox();

protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const root = app.getAppPath();
const executor = new ExecutorHost(join(root, "dist", "executor", "executor.cjs"));

const handlers = new Map<string, (args: unknown) => unknown>();
export function handle<C extends MainChannel>(channel: C, fn: (args: unknown) => unknown): void {
  handlers.set(channel, fn);
}

function registerIpc(): void {
  for (const channel of Object.keys(MAIN_INVOKE)) {
    ipcMain.handle(channel, async (e, ...args: unknown[]) => {
      // Вызовы принимаются только от страниц приложения.
      if (new URL(e.senderFrame?.url ?? "about:blank").origin !== APP_ORIGIN) throw new Error("forbidden sender");
      const parsed = validateInvoke(MAIN_INVOKE, channel, args);
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`not available: ${channel}`);
      return fn(parsed);
    });
  }
}

handle("link.open", (args) => openExternalSafe((args as [{ url: string }])[0].url));
handle("state.get", () => ({ version: app.getVersion() }));

void app.whenReady().then(async () => {
  const site = await staticSite(join(root, "renderer", "out"));
  protocol.handle(APP_SCHEME, async (req) => {
    const r = await site.serve(req.url);
    return new Response(typeof r.body === "string" ? r.body : new Uint8Array(r.body), { status: r.status, headers: r.headers });
  });
  registerIpc();
  executor.start();
  if (process.env.MB_E2E === "1") (globalThis as { __mb?: unknown }).__mb = { executor };
  createSecureWindow({ preload: join(root, "dist", "preload", "preload.cjs"), url: `${APP_SCHEME}://${APP_HOST}/` });
});

app.on("window-all-closed", () => {
  executor.stop();
  app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createSecureWindow({ preload: join(root, "dist", "preload", "preload.cjs"), url: `${APP_SCHEME}://${APP_HOST}/` });
});
