import { BrowserWindow, shell, type WebContents } from "electron";
import { APP_ORIGIN } from "./app-protocol.js";

/** External links — http(s) only, opened exclusively in the system browser (task 2.2). */
export function openExternalSafe(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  void shell.openExternal(u.toString());
  return true;
}

/** Disallows navigation, new windows, and webviews: the app window stays on its own UI (spec `local-access-security`). */
export function lockNavigation(wc: WebContents): void {
  wc.on("will-navigate", (e, url) => {
    if (new URL(url).origin === APP_ORIGIN) return;
    e.preventDefault();
    openExternalSafe(url);
  });
  wc.on("will-redirect", (e, url) => {
    if (new URL(url).origin !== APP_ORIGIN) e.preventDefault();
  });
  wc.on("will-attach-webview", (e) => e.preventDefault());
  wc.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url);
    return { action: "deny" };
  });
  wc.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  wc.session.setPermissionCheckHandler(() => false);
}

export interface WindowOptions {
  readonly preload: string;
  readonly icon: string;
  readonly url: string;
  readonly width?: number;
  readonly height?: number;
  readonly title?: string;
  readonly parent?: BrowserWindow;
  readonly modal?: boolean;
  readonly forwardConsole?: boolean;
}

/** Sandboxed renderer window without Node.js (task 2.1). */
export function createSecureWindow(o: WindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    icon: o.icon,
    width: o.width ?? 1100,
    height: o.height ?? 760,
    title: o.title ?? "Meridian0",
    show: false,
    // Application menu is not needed in the window; background color matches the dark theme to prevent a white flash on load.
    autoHideMenuBar: true,
    backgroundColor: "#262624",
    ...(o.parent ? { parent: o.parent, modal: o.modal ?? false } : {}),
    webPreferences: {
      preload: o.preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
    },
  });
  lockNavigation(win.webContents);
  if (o.forwardConsole) {
    win.webContents.on("console-message", (details) => {
      if (details.level === "warning" || details.level === "error") {
        console.warn(`[renderer:${details.level}] ${details.message} (${details.sourceId}:${details.lineNumber})`);
      }
    });
  }
  win.once("ready-to-show", () => win.show());
  void win.loadURL(o.url);
  return win;
}
