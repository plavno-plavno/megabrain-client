import { BrowserWindow, shell, type WebContents } from "electron";
import { APP_ORIGIN } from "./app-protocol.js";

/** Внешние ссылки — только http(s), и только в системном браузере (задача 2.2). */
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

/** Запрет навигации, новых окон и webview: окно приложения остаётся на своём интерфейсе (спека `local-access-security`). */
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
  readonly url: string;
  readonly width?: number;
  readonly height?: number;
  readonly title?: string;
  readonly parent?: BrowserWindow;
  readonly modal?: boolean;
  readonly forwardConsole?: boolean;
}

/** Окно renderer'а в песочнице без Node.js (задача 2.1). */
export function createSecureWindow(o: WindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: o.width ?? 1100,
    height: o.height ?? 760,
    title: o.title ?? "megabrain",
    show: false,
    // Меню приложения не нужно в окне; цвет фона совпадает с тёмной темой, чтобы не мигало белым при загрузке.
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
