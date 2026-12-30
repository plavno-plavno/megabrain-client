import { app } from "electron";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startUpdates } from "./updates.js";

declare const UPDATE_PUBLIC_KEY: string;

// Use the same profile for the installed copy and every signed release.
const legacyProfile = join(app.getPath("appData"), app.isPackaged ? "megabrain" : "megabrain-client");
const lowercaseProfile = join(app.getPath("appData"), "meridian0");
if (process.env.MB_USER_DATA) app.setPath("userData", process.env.MB_USER_DATA);
else if (existsSync(legacyProfile)) app.setPath("userData", legacyProfile);
else if (existsSync(lowercaseProfile)) app.setPath("userData", lowercaseProfile);
app.enableSandbox();

const testing = process.env.MB_E2E === "1";
if (!testing && !app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  let root = app.getAppPath();
  if (app.isPackaged && !testing && UPDATE_PUBLIC_KEY) {
    try {
      const updates = startUpdates(app.getPath("userData"), app.getVersion(), process.versions.electron, UPDATE_PUBLIC_KEY);
      root = updates.root ?? root;
      app.once("browser-window-created", (_event, window) => {
        window.webContents.once("did-finish-load", () => {
          try {
            updates.ready();
          } catch {
            console.warn("Could not commit Meridian update");
            return;
          }
          const check = async () => {
            try {
              await updates.check();
            } catch {
              console.warn("Meridian update unavailable");
            }
            setTimeout(check, 4 * 60 * 60 * 1000).unref();
          };
          void check();
        });
      });
    } catch {
      console.warn("Meridian update storage unavailable");
    }
  }
  // Both the installed and updated applications are self-contained CommonJS bundles.
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- synchronous launch before Electron ready
  require(join(root, "dist", "main", "application.cjs"));
}
