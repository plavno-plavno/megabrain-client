import { openThreadCache } from "./thread-cache.js";
import { codingDevice } from "./coding.js";
import { fileResult, registerCloudCommands } from "./cloud-commands.js";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { prepareLinuxRestart, restartArgs } from "./restart.js";
import { watchReleases } from "./release-monitor.js";
import { releaseDownloader } from "./updates.js";
import { AppLock } from "./app-lock.js";
import { app, clipboard, powerMonitor, BrowserWindow, dialog, ipcMain, Notification, protocol, safeStorage, shell, type WebContents } from "electron";
import { APPROVAL_INVOKE, MAIN_INVOKE, UI_EVENT_CHANNEL, validateInvoke, type ApprovalChannel, type MainChannel } from "../shared/ipc.js";
import { isHtmlPath, PAGE_EDITABLE_MAX_BYTES, type PagePreviewBounds } from "../shared/page-agent.js";
import type { UiEvent, UiSnapshot } from "../shared/ui.js";
import { APP_HOST, APP_ORIGIN, APP_SCHEME, staticSite } from "./app-protocol.js";
import { ApprovalQueue } from "./approvals.js";
import { ClientCore } from "./core.js";
import { fileOpLog } from "./device/oplog.js";
import { DevicePipeline } from "./device/pipeline.js";
import { ExecutorHost } from "./executor-host.js";
import { pickFilesWithFallback } from "./file-picker.js";
import { PAGE_PREVIEW_SCHEME_PRIVILEGE, PagePreviewManager } from "./page-preview.js";
import { WorkspaceSearch } from "./search.js";
import { SpaceActions } from "./space-actions.js";
import { SpaceFiles, SpaceFilesError } from "./space-files.js";
import { SpacesService } from "./spaces.js";
import { Conversations } from "./conversations.js";
import { tr } from "./i18n.js";
import { type Language } from "../shared/i18n.js";
import { LanguageService } from "./language.js";
import { fileCursorStore } from "./gateway/cursor-store.js";
import { RootsManager } from "./roots.js";
import { CortexApi, CortexError } from "./session/cortex-api.js";
import { LoginError, OidcLogin } from "./session/oidc.js";
import { deferredSecretStore, encryptedFileSecretStore, memorySecretStore, type SecretStore } from "./session/secret-store.js";
import { SessionManager } from "./session/session-manager.js";
import { UiEventCoalescer } from "./ui-event-coalescer.js";
import { createSecureWindow, openExternalSafe } from "./window.js";

// Linux: system file picker dialog — GTK instead of XDG portal. The GNOME portal hangs on file selection
// (log: xdg-desktop-portal-gnome killed, "Request cancelled by user"), preventing file attachment.
if (process.platform === "linux") app.commandLine.appendSwitch("xdg-portal-required-version", "999");

declare const UPDATE_PUBLIC_KEY: string;
let releases: ReturnType<typeof watchReleases> | undefined;
let restarting = false;
const E2E = process.env.MB_E2E === "1";
if (!app.isPackaged && !E2E && process.platform === "linux") {
  // A driver warning alone does not tell us whether Chromium fell back to software.
  let lastCompositing: string | undefined;
  app.on("gpu-info-update", () => {
    const { gpu_compositing } = app.getGPUFeatureStatus();
    if (gpu_compositing && gpu_compositing !== lastCompositing) {
      lastCompositing = gpu_compositing;
      console.info(`[Electron] gpu_compositing=${gpu_compositing}`);
    }
  });
}
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  PAGE_PREVIEW_SCHEME_PRIVILEGE,
]);

const root = join(__dirname, "..", "..");
const appIcon = join(root, "renderer", "out", "media", "meridian-icon.png");
const profile = app.getPath("userData");
const CONFIG = {
  cortexUrl: process.env.MB_CORTEX_URL ?? "https://meridian.plavno.app",
  gatewayUrl: process.env.MB_GATEWAY_URL ?? "wss://meridian.plavno.app/v1/connect",
  // Additional root certificate — only for test environments, not in the packaged application.
  gatewayCa: !app.isPackaged || E2E ? (process.env.MB_GATEWAY_CA_FILE ? readFileSync(process.env.MB_GATEWAY_CA_FILE, "utf8") : undefined) : undefined,
};

// An opt-in local presentation view. Keep existing conversations and spaces intact on the server.
const atlasDemo = !app.isPackaged && process.env.MB_ATLAS_DEMO === "1" && CONFIG.cortexUrl === "http://127.0.0.1:3100";

const executor = new ExecutorHost(join(root, "dist", "executor", "executor.cjs"));
let mainWindow: BrowserWindow | undefined;
let approvalWindow: BrowserWindow | undefined;

let restoring = true;
const notifications = new Set<Notification>();
function notifyDesktop(title: string, body: string, onClick?: () => void) {
  if (appLock.locked || !Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: appIcon, silent: true });
  notifications.add(n);
  n.on("close", () => notifications.delete(n));
  n.on("failed", () => notifications.delete(n));
  n.on("click", () => {
    if (appLock.locked) return;
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.show();
    mainWindow?.focus();
    onClick?.();
  });
  n.show();
}

function startReleaseMonitor() {
  if (releases || !app.isPackaged || E2E || !UPDATE_PUBLIC_KEY) return;
  try {
    // app.getVersion() reports the base installer, which can be older than the running ASAR.
    const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const downloader = releaseDownloader(profile, version, process.versions.electron, UPDATE_PUBLIC_KEY);
    releases = watchReleases(downloader, (update) => {
      emit({ kind: "client.update", update });
      if (update.phase === "ready" && !mainWindow?.isFocused()) {
        notifyDesktop(tr("Обновление Meridian0"), tr("Версия {version} готова к установке", { version: update.version }));
      }
    });
  } catch {
    console.warn("Meridian update storage unavailable");
  }
}
const appLock = new AppLock(profile, (state) => {
  pagePreview.setLocked(state.locked);
  if (state.locked) {
    approvalWindow?.hide();
    for (const n of notifications) n.close();
    notifications.clear();
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("lock.changed", state);
  if (!state.locked && state.configured) approvals.resume();
});

const sendUiEvent = (e: UiEvent) => {
  if (e.kind === "space.revoked" && e.reason !== "role_changed") {
    spaceActions?.invalidateSpaceCache(e.spaceId);
    void pagePreview?.closeForSpace(e.spaceId);
  } else if (e.kind === "status" && e.status.session.state !== "signed_in") {
    spaceActions?.clearCache();
  } else if (e.kind === "dialog" && e.event.type === "tool.finished") {
    if (e.event.tool === "workspace_apply" && e.event.outcome === "ok") {
      spaceActions?.clearCache();
      sendUiEvent({ kind:"spaces.updated" });
    }
    const ev = e.event as { artifact?: { path?: string }; spaceId?: string };
    if (ev.artifact?.path) {
      spaceActions?.invalidateCache(ev.artifact.path, ev.spaceId);
    }
  }
  if (!appLock.locked && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(UI_EVENT_CHANNEL, e);
};
const uiCoalescer = new UiEventCoalescer(sendUiEvent);
const emit = (e: UiEvent) => uiCoalescer.emit(e);
const logAttach = (msg: string) => {
  if (!app.isPackaged && !E2E) console.log(msg);
};

/**
 * OS keychain via safeStorage (initialized after `app.whenReady()` so D-Bus libsecret/kwallet and
 * asynchronous `os_crypt_async` can connect on Linux); without it, in-memory only.
 */
async function initSecretStore(): Promise<SecretStore> {
  const hasAsync = typeof safeStorage.isAsyncEncryptionAvailable === "function";
  const asyncAvail = hasAsync ? await safeStorage.isAsyncEncryptionAvailable().catch(() => false) : false;
  const available = asyncAvail || safeStorage.isEncryptionAvailable();
  if (!available) return memorySecretStore();
  if (process.platform === "linux") {
    const backend = safeStorage.getSelectedStorageBackend();
    if (backend === "basic_text" || backend === "unknown") return memorySecretStore();
  }
  const cipher = asyncAvail
    ? {
        encrypt: (s: string) => safeStorage.encryptStringAsync(s),
        decrypt: async (b: Buffer) => (await safeStorage.decryptStringAsync(b)).result,
      }
    : {
        encrypt: (s: string) => safeStorage.encryptString(s),
        decrypt: (b: Buffer) => safeStorage.decryptString(b),
      };
  return encryptedFileSecretStore(join(profile, "secrets"), cipher);
}

const cortex = new CortexApi(CONFIG.cortexUrl);
const oidc: OidcLogin = new OidcLogin({
  cortexUrl: CONFIG.cortexUrl,
  uiLocale: () => language.language,
  openBrowser: async (url) => {
    if (E2E && process.env.MB_E2E_BROWSER === "follow") {
      // Test "system browser": completes sign-in with the test provider and returns the callback link to the app.
      const res = await fetch(url, { redirect: "manual" });
      oidc.deliver(res.headers.get("location") ?? "");
      return;
    }
    await shell.openExternal(url);
  },
});

// UI language: cortex profile, last known before sign-in, otherwise English. Changes are broadcast to windows via an event.
let avatar: { avatarUrl?: string | null; customAvatar?: boolean } = {};
let avatarGeneration = 0;

function applyAvatar(url: string | null, custom: boolean) {
  if (avatar.avatarUrl === url && avatar.customAvatar === custom) return;
  avatar = { avatarUrl: url, customAvatar: custom };
  emit({ kind: "status", status: core.status() });
}

const language = new LanguageService({
  file: join(profile, "language.json"),
  fetchProfile: () => {
    const token = session.token;
    const generation = avatarGeneration;
    return token ? cortex.getSettings(token).then((r) => {
      if (token === session.token && generation === avatarGeneration && r.avatarUrl !== undefined) {
        applyAvatar(r.avatarUrl, Boolean(r.customAvatar));
      }
      return r.language;
    }) : undefined;
  },
  onChange: () => {
    emit({ kind: "language", ...language.view() });
    if (approvalWindow && !approvalWindow.isDestroyed()) {
      approvalWindow.setTitle(tr("Согласование — Meridian0"));
      approvalWindow.webContents.send("approval.changed");
    }
  },
});
let languageCheckedAt = 0;
/** Language may have changed in the profile (web console, another device): check on window focus, at most once per minute. */
const refreshLanguage = (force = false) => {
  if (!force && Date.now() - languageCheckedAt < 60_000) return;
  languageCheckedAt = Date.now();
  void language.refresh();
};

let lastPolicy = "";
const secrets = deferredSecretStore();
let threadCache: Awaited<ReturnType<typeof openThreadCache>>;
const session = new SessionManager({
  secrets,
  deviceIds: secrets,
  cortex,
  oidc,
  device: { name: hostname(), platform: process.platform },
  onChange: (s) => {
    if (s.state !== "signed_in") {
      avatarGeneration++;
      avatar = {};
    }
    appLock.account(s.state === "signed_in" ? s.account : undefined, restoring);
    const policy = JSON.stringify(s.policy ?? null);
    if (policy !== lastPolicy) {
      lastPolicy = policy;
      // Updated policy: re-send client.hello with up-to-date folders and tools.
      core?.announce();
    }
    if (core) emit({ kind: "status", status: core.status() });
  },
});

const roots = new RootsManager({
  dir: profile,
  deny: { platform: process.platform, home: homedir() },
  pickFolder: async () => {
    const e2e = (globalThis as { __mb?: { nextPick?: string } }).__mb;
    if (E2E && e2e?.nextPick !== undefined) return e2e.nextPick || undefined;
    const r = mainWindow ? await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] }) : await dialog.showOpenDialog({ properties: ["openDirectory"] });
    return r.canceled ? undefined : r.filePaths[0];
  },
  confirmHome: async (path) => {
    const opts = {
      type: "warning" as const,
      buttons: [tr("Открыть"), tr("Отмена")],
      defaultId: 1,
      cancelId: 1,
      message: tr("Открыть домашнюю папку целиком?"),
      detail: `${path}\n\n${tr("Агент сможет искать и читать файлы во всей домашней папке (кроме закрытого списка). Лучше открыть отдельную папку с рабочими документами.")}`,
    };
    if (E2E) return true;
    const r = mainWindow ? await dialog.showMessageBox(mainWindow, opts) : await dialog.showMessageBox(opts);
    return r.response === 0;
  },
  allowRoots: () => session.snapshot().policy?.allowRoots === true,
  onChange: () => {
    emit({ kind: "roots", roots: roots.list(), filesEnabled: roots.filesEnabled });
    core?.announce();
  },
});

const canDecideApproval = (a: { spaceId?: string; initiatedBy?:string }): boolean => {
  if (!a.spaceId) return true;
  return !!a.initiatedBy && a.initiatedBy===session.snapshot().account?.userId && spacesService.roleOf(a.spaceId) !== "viewer";
};

const approvals = new ApprovalQueue(
  {
    show: () => {
      if (appLock.locked) return;
      if (approvalWindow && !approvalWindow.isDestroyed()) {
        approvalWindow.webContents.send("approval.changed");
        approvalWindow.show();
        approvalWindow.focus();
        return;
      }
      approvalWindow = createSecureWindow({
        icon: appIcon,
        preload: join(root, "dist", "preload", "approval-preload.cjs"),
        url: `${APP_SCHEME}://${APP_HOST}/approval`,
        width: 620,
        height: 640,
        title: tr("Согласование — Meridian0"),
        ...(mainWindow ? { parent: mainWindow } : {}),
      });
      approvalWindow.on("show", () => {
        if (appLock.locked) approvalWindow?.hide();
      });
      approvalWindow.on("closed", () => {
        approvalWindow = undefined;
        approvals.windowClosed();
      });
    },
    close: () => {
      const w = approvalWindow;
      approvalWindow = undefined;
      if (w && !w.isDestroyed()) w.close();
    },
  },
  (requestId, decision) => core.decide(requestId, decision),
  {
    resolveSpace: (a) => ({
      ...(a.spaceId ? { spaceName: spacesService.titleOf(a.spaceId) ?? a.spaceTitle ?? a.spaceId } : {}),
      ...(a.spaceId && a.threadId ? { threadName: spacesService.threadTitleOf(a.spaceId, a.threadId) ?? a.threadTitle ?? a.threadId } : {}),
    }),
    canDecide: canDecideApproval,
  },
);

const oplog = fileOpLog(join(profile, "operations.jsonl"));
const pipeline = new DevicePipeline({
  executor: { request: (m) => executor.request(m), abort: (id) => executor.abort(id) },
  log: oplog,
  roots: () => roots.effective(),
  unavailableRoot: (id) => roots.list().some((r) => r.id === id && !r.available),
  enabled: () => roots.filesEnabled,
  uploadFileTypes: () => session.snapshot().policy?.uploadFileTypes,
  confirmUpload: (c, signal) => approvals.askUpload(c, signal),
});

// Workspace files: requests go over the gateway connection; the executor reads the file itself.
const spaceFiles = new SpaceFiles({
  send: (m) => core.sendRequest(m),
  executor: { request: (m) => executor.request(m) },
  uploadFileTypes: () => session.snapshot().policy?.uploadFileTypes,
});
const spaceActions = new SpaceActions({
  files: spaceFiles,
  emit,
  log: logAttach,
  tempDir: () => app.getPath("temp"),
  downloadsDir: () => app.getPath("downloads"),
  pickFiles: async () => {
    const paths = await pickFilesWithFallback({
      title: tr("Приложить файлы"),
      e2e: E2E,
      log: logAttach,
      electronPick: async () => {
        const r = mainWindow
          ? await dialog.showOpenDialog(mainWindow, { title: tr("Приложить файлы"), properties: ["openFile", "multiSelections"] })
          : await dialog.showOpenDialog({ title: tr("Приложить файлы"), properties: ["openFile", "multiSelections"] });
        logAttach(`[attach] showOpenDialog canceled=${r.canceled} count=${r.filePaths.length}`);
        return r.canceled ? [] : r.filePaths;
      },
    });
    if (paths.length > 0 && mainWindow && !mainWindow.isDestroyed()) mainWindow.focus();
    return paths;
  },
  pickSavePath: async (defaultPath) => {
    const r = mainWindow ? await dialog.showSaveDialog(mainWindow, { defaultPath }) : await dialog.showSaveDialog({ defaultPath });
    return r.canceled ? undefined : r.filePath;
  },
  openPath: (p) => shell.openPath(p),
  tr,
});

const e2eHangTimeout = E2E && process.env.MB_PAGE_HANG_TIMEOUT_MS ? Number(process.env.MB_PAGE_HANG_TIMEOUT_MS) : undefined;
const pagePreview = new PagePreviewManager({
  getMainWindow: () => mainWindow,
  downloadHtml: (path, spaceId) => spaceActions.downloadHtml(path, spaceId),
  emit,
  preloadPath: join(root, "dist", "preload", "page-preview-preload.cjs"),
  ...(e2eHangTimeout && Number.isFinite(e2eHangTimeout) && e2eHangTimeout > 0
    ? { hangTimeoutMs: e2eHangTimeout, heartbeatIntervalMs: Math.min(200, Math.max(50, Math.floor(e2eHangTimeout / 5))) }
    : {}),
});

// User conversations: switching the current conversation (here or on another device) is reflected in the feed.
let refreshing: Promise<void> | undefined;
let refreshAgain = false;
/** Display the current conversation from the server; repeated events during the request coalesce into a single retry. */
function refreshConversation(): void {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = conversations
    .current()
    .then((r) => core.showConversation(r.messages))
    .catch(() => undefined)
    .finally(() => {
      refreshing = undefined;
      if (refreshAgain) {
        refreshAgain = false;
        refreshConversation();
      }
    });
}
const conversations = new Conversations({ send: (m) => core.sendRequest(m), onSwitched: refreshConversation });
const workspaceSearch = new WorkspaceSearch({ send: (m) => core.sendRequest(m) });

const spacesService: SpacesService = new SpacesService({
  cortex,
  token: () => session.token,
  send: (m) => core.sendRequest(m),
  onSpaceRevoked: (notice) => core.revokeSpace(notice.spaceId, notice.reason, notice.role),
  onThreadActivity: (ev) => core.handleThreadActivity(ev),
  onThreadReadWatermark: (ev) => core.handleThreadReadWatermark(ev),
  onThreadDeletedActivity: () => void spacesService.syncUnread().then((s) => core.applyUnreadSnapshot(s)).catch(() => undefined),
});

const core: ClientCore = new ClientCore({
  avatar: () => avatar,
  files: spaceFiles,
  conversations,
  spaces: spacesService,
  search: workspaceSearch,
  currentAuthor: (spaceId) => {
    const acc = session.snapshot().account;
    if (!acc) return undefined;
    const member = spacesService.memberOf(spaceId, acc.userId);
    const role = member?.role ?? spacesService.roleOf(spaceId);
    return {
      kind: "user",
      id: acc.userId,
      name: member?.name ?? acc.email,
      ...(role ? { role } : {}),
    };
  },
  canApprove: canDecideApproval,
  spaceTitleOf: (spaceId) => spacesService.titleOf(spaceId),
  threadTitleOf: (spaceId, threadId) => spacesService.threadTitleOf(spaceId, threadId),
  onSyncUnread: () => void spacesService.syncUnread().then((s) => core.applyUnreadSnapshot(s)).catch(() => undefined),
  gatewayUrl: CONFIG.gatewayUrl,
  ...(CONFIG.gatewayCa ? { gatewayCa: CONFIG.gatewayCa } : {}),
  session,
  historyFor: (account) => threadCache?.forAccount(account),
  cursorFor: (a) => fileCursorStore(join(profile, `cursor-${Buffer.from(`${a.tenant}:${a.userId}`).toString("base64url")}`)),
  platform: {
    notify: notifyDesktop,
    setBadgeCount: (count) => {
      try {
        app.setBadgeCount(count);
      } catch {
        // on platforms without dock badge support
      }
    },
    isFocused: () => mainWindow?.isFocused() === true,
    emit,
    showApproval: (a) => approvals.addServer(a),
    closeApproval: (id) => approvals.remove(id),
  },
  roots: { announced: () => roots.effective().map((r) => ({ id: r.id, name: r.name, path: r.path })) },
  device: pipeline,
});

/** Session is active: folders for this account, accepting calls, connection. */
async function onSignedIn(): Promise<void> {
  const s = session.snapshot();
  roots.setAccount(s.account);
  pipeline.reopen();
  refreshLanguage(true);
  await core.connect();
}

function snapshot(): UiSnapshot {
  return {
    status: core.status(),
    dialog: core.dialogState,
    dialogs: core.allDialogs(),
    inbox: core.approvalInbox,
    roots: roots.list(),
    filesEnabled: roots.filesEnabled,
  };
}

const handlers = new Map<string, (args: unknown) => unknown>();
export function handle<C extends MainChannel>(channel: C, fn: (args: unknown) => unknown): void {
  handlers.set(channel, fn);
}
const { withToken } = registerCloudCommands(handle, {
  core, session, spaceFiles, spaceActions, spacesService, conversations, workspaceSearch, cortex, emit, atlasDemo,
});
const first = <T>(args: unknown) => (args as [T])[0];

handle("lock.state", () => appLock.view());
handle("lock.now", () => appLock.lock());
handle("lock.unlock", (a) => appLock.verify(first<string>(a)));
handle("lock.setup", (a) => {
  const setup = first<{ password: string; next: string; minutes: number }>(a);
  return appLock.verify(setup.password, setup);
});
handle("session.login", async () => {
  try {
    await session.login();
    await onSignedIn();
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e instanceof LoginError ? { kind: e.kind, message: e.message } : { kind: "failed", message: "Не удалось войти" } };
  }
});
handle("session.cancelLogin", () => oidc.cancel());
handle("session.copyLoginLink", async () => {
  const url = oidc.pendingUrl;
  if (!url) return false;
  await clipboard.writeText(url);
  return oidc.pendingUrl === url;
});
handle("session.logout", async () => {
  coding.stop();
  spaceActions.clearCache();
  await pagePreview.closeAll();
  approvals.clear();
  await core.logout();
  roots.setAccount(undefined);
  return { ok: true };
});
handle("state.get", () => snapshot());
handle("update.get", () => releases?.current());
handle("update.restart", async (args) => {
  const version = first<string>(args);
  const window = mainWindow;
  if (!window || restarting || !releases?.canRestart(version)) return false;
  restarting = true;
  try {
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      message: tr("Установить Meridian0 {version}?", { version }),
      detail: tr("Сохраните изменения перед перезапуском приложения."),
      buttons: [tr("Перезапустить"), tr("Позже")],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0 || appLock.locked || window.isDestroyed() || !releases.canRestart(version)) return false;
    try {
      if (process.platform === "linux") {
        const ok = await prepareLinuxRestart(process.env.APPIMAGE || process.execPath, restartArgs(process.argv.slice(1)),
          () => !appLock.locked && !window.isDestroyed() && !!releases?.canRestart(version));
        if (!ok) return false;
      } else {
        app.relaunch();
      }
    } catch {
      if (!window.isDestroyed() && !appLock.locked) {
        await dialog.showMessageBox(window, {
          type: "warning",
          message: tr("Не удалось перезапустить Meridian автоматически. Закройте и снова откройте приложение для установки обновления."),
        });
      }
      return false;
    }
    app.quit();
    return true;
  } finally {
    if (!cursorsFlushedForQuit) restarting = false;
  }
});
handle("space.attachPick", (a) => {
  const opt = Array.isArray(a) && a.length > 0 ? first<{ spaceId?: string; streamKey?: string; originThreadId?: string }>(a) : undefined;
  logAttach(`[attach] ipc space.attachPick space=${Boolean(opt?.spaceId)} stream=${Boolean(opt?.streamKey)}`);
  return spaceActions.attachPicked(opt);
});
handle("space.attachPaths", (a) => {
  const m = first<{ paths: string[]; spaceId?: string; streamKey?: string; originThreadId?: string }>(a);
  logAttach(`[attach] ipc space.attachPaths count=${m.paths.length} space=${Boolean(m.spaceId)} stream=${Boolean(m.streamKey)}`);
  return spaceActions.attachPaths(m.paths, {
    ...(m.spaceId ? { spaceId: m.spaceId } : {}),
    ...(m.streamKey ? { streamKey: m.streamKey } : {}),
    ...(m.originThreadId ? { originThreadId: m.originThreadId } : {}),
  });
});
handle("space.attachBuffers", (a) => {
  const m = first<{ files: { name: string; data: Uint8Array }[]; spaceId?: string; streamKey?: string; originThreadId?: string }>(a);
  logAttach(`[attach] ipc space.attachBuffers count=${m.files.length} space=${Boolean(m.spaceId)} stream=${Boolean(m.streamKey)}`);
  return spaceActions.attachBuffers(m.files, {
    ...(m.spaceId ? { spaceId: m.spaceId } : {}),
    ...(m.streamKey ? { streamKey: m.streamKey } : {}),
    ...(m.originThreadId ? { originThreadId: m.originThreadId } : {}),
  });
});
handle("space.open", (a) => {
  const m = first<{ path: string; spaceId?: string }>(a);
  return fileResult(() => spaceActions.open(m.path, m.spaceId));
});
handle("space.save", (a) => {
  const m = first<{ path: string; spaceId?: string }>(a);
  return fileResult(() => spaceActions.save(m.path, m.spaceId));
});
handle("roots.pick", () => roots.pick());
handle("roots.close", (a) => roots.close(first<{ rootId: string }>(a).rootId));
handle("files.setEnabled", (a) => {
  const on = first<{ enabled: boolean }>(a).enabled;
  // Disabling file access aborts in-flight calls.
  if (!on) {
    coding.stop();
    pipeline.abortAll("files disabled");
    pipeline.reopen();
  }
  roots.setFilesEnabled(on);
  return on;
});
handle("opslog.list", () => oplog.list());
// Notification wizard: mailbox sign-in opens in the system browser; the app window stays on its UI.
handle("settings.connectMailbox", (a) =>
  withToken(async (t) => {
    const p = first<{ provider: string }>(a).provider;
    if (p !== "google" && p !== "microsoft") throw new CortexError(400, "invalid_provider", "unknown mail provider");
    const { url } = await cortex.startMailbox(t, p);
    if (!openExternalSafe(url)) throw new CortexError(400, "invalid_url", "cannot open the sign-in page");
    return true;
  }),
);
handle("settings.getLanguage", () => language.view());
handle("settings.setAvatar", (args) => withToken(async (token) => {
  const saved = await cortex.setAvatar(token, first<string | null>(args));
  if (session.token !== token) throw new Error("account changed");
  avatarGeneration++;
  applyAvatar(saved.avatarUrl, saved.customAvatar);
  return saved;
}));
handle("settings.setLanguage", (args) => withToken(async (token) => {
  const selected = first<Language>(args);
  const saved = await cortex.setLanguage(token, selected);
  if (session.token !== token || saved.language !== selected) throw new Error("language not confirmed");
  language.set(selected);
  languageCheckedAt = Date.now();
  return language.view();
}));
handle("approval.open", (a) => {
  const id = first<{ requestId: string }>(a).requestId;
  const pending = core.pendingApprovals().find((x) => x.requestId === id);
  if (!pending || !canDecideApproval(pending)) return false;
  approvals.reopen(pending);
  return true;
});
async function sendConnector(input: {command:Record<string,unknown>;space?:string}) {
  const token = session.token;
  const url = new URL("/v1/connectors", CONFIG.gatewayUrl);
  // The unpackaged stand runs on loopback. Its HTTP exception is for availability checks only.
  const local = !app.isPackaged && url.protocol === "ws:" && url.hostname === "127.0.0.1" && input.command.op === "list";
  if (!token || (!local && url.protocol !== "wss:")) throw new Error("unavailable");
  url.protocol = local ? "http:" : "https:";
  return new Promise<unknown>((resolve, reject) => {
    const fail = () => reject(new Error("connector_unavailable"));
    const request = local ? httpRequest : httpsRequest;
    const req = request(url, {
      method: "POST", ca: CONFIG.gatewayCa, signal: AbortSignal.timeout(26000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("error", fail);
      res.on("data", (chunk: Buffer) => {
        if ((size += chunk.length) > 12 * 1024 * 1024) return res.destroy(new Error("too_large"));
        chunks.push(chunk);
      });
      res.on("end", () => {
        if (res.statusCode !== 200 || session.token !== token) return fail();
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          fail();
        }
      });
    });
    req.on("error", fail);
    req.end(JSON.stringify(input));
  });
}
const coding = codingDevice({
  profile, send:sendConnector, login:openExternalSafe, snapshot:()=>session.snapshot(),
  enabled:()=>roots.filesEnabled && !appLock.locked,
});
handle("connectors.command", (args) => {
  const input=first<{command:Record<string,unknown>;space?:string}>(args);
  if(input.command.op==="coding.local")return coding.command(input.space,input.command);
  if(input.command.op==="coding" && ["start","register","finish"].includes(String(input.command.action)))throw Error("device only");
  return sendConnector(input);
});
handle("link.open", (a) => openExternalSafe(first<{ url: string }>(a).url));
handle("pagePreview.open", (a) => {
  const m = first<{ path: string; spaceId?: string; expectedSha256?: string; reportPath?: string }>(a);
  return fileResult(() => pagePreview.open(m));
});
handle("pagePreview.setBounds", (a) => {
  const m = first<{ previewId: string; bounds: PagePreviewBounds }>(a);
  return pagePreview.setBounds(m.previewId, m.bounds);
});
handle("pagePreview.setVisible", (a) => {
  const m = first<{ previewId: string; visible: boolean }>(a);
  return pagePreview.setVisible(m.previewId, m.visible);
});
handle("pagePreview.reload", (a) => pagePreview.reload(first<{ previewId: string }>(a).previewId));
handle("pagePreview.focus", (a) => pagePreview.focus(first<{ previewId: string }>(a).previewId));
handle("pagePreview.close", (a) => pagePreview.close(first<{ previewId: string }>(a).previewId));
handle("pagePreview.readSource", (a) =>
  fileResult(async () => {
    const m = first<{ path: string; spaceId?: string }>(a);
    if (!isHtmlPath(m.path)) throw new SpaceFilesError("unsupported", "only html files can be read");
    const cached = pagePreview.getCachedBytes(m.path, m.spaceId);
    const data = cached ?? (await spaceActions.downloadHtml(m.path, m.spaceId));
    return {
      text: new TextDecoder("utf-8").decode(data),
      bytes: data.byteLength,
      editable: data.byteLength <= PAGE_EDITABLE_MAX_BYTES,
    };
  }),
);
handle("pagePreview.openInBrowser", (a) => {
  const m = first<{ path: string; spaceId?: string; confirmed: true }>(a);
  return fileResult(() => spaceActions.openHtmlInBrowser(m.path, m.confirmed, m.spaceId));
});
const approvalHandlers: Record<ApprovalChannel, (args: unknown) => unknown> = {
  "approval.current": () => approvals.current(),
  "approval.decide": (a) => {
    const {requestId,decision}=first<{requestId:string;decision:"approve"|"reject"}>(a);
    return approvals.current()?.requestId===requestId && approvals.decide(decision);
  },
  "approval.language": () => language.language,
};

/** Application page: `app://ui/...` (for a custom scheme in Node, `origin` is "null", so scheme and host are checked instead). */
const fromApp = (wc: WebContents, frameUrl: string | undefined) => {
  if (wc.isDestroyed() || !frameUrl) return false;
  try {
    const u = new URL(frameUrl);
    return `${u.protocol}//${u.host}` === APP_ORIGIN;
  } catch {
    return false;
  }
};

function registerIpc(): void {
  for (const channel of Object.keys(MAIN_INVOKE)) {
    ipcMain.handle(channel, async (e, ...args: unknown[]) => {
      // Calls are accepted only from the main application window.
      if (!fromApp(e.sender, e.senderFrame?.url) || e.sender.id !== mainWindow?.webContents.id) throw new Error("forbidden sender");
      appLock.check();
      if (appLock.locked && !["lock.state", "lock.unlock", "session.logout", "settings.getLanguage"].includes(channel)) throw Error("locked");
      const parsed = validateInvoke(MAIN_INVOKE, channel, args);
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`not available: ${channel}`);
      return fn(parsed);
    });
  }
  for (const channel of Object.keys(APPROVAL_INVOKE) as ApprovalChannel[]) {
    ipcMain.handle(channel, async (e, ...args: unknown[]) => {
      // Decisions are accepted only from the approval window.
      if (!fromApp(e.sender, e.senderFrame?.url) || e.sender.id !== approvalWindow?.webContents.id) throw new Error("forbidden sender");
      appLock.check();
      if (appLock.locked) throw Error("locked");
      return approvalHandlers[channel](validateInvoke(APPROVAL_INVOKE, channel, args));
    });
  }
  ipcMain.on("pagePreview.unconsumedEscape", (e) => {
    pagePreview.handleUnconsumedEscape(e.sender.id);
  });
}

/** SSO callback URL. */
function handleDeepLink(url: string | undefined): void {
  if (!url?.startsWith("megabrain://auth/callback")) return;
  const accepted = oidc.deliver(url);
  // Sign-in diagnostics without code and state values.
  if (!app.isPackaged) console.log(`[deeplink] callback received, accepted=${accepted}, pending=${oidc.inProgress}`);
}
app.on("open-url", (e, url) => {
  e.preventDefault();
  handleDeepLink(url);
});
app.on("second-instance", (_e, argv) => {
  handleDeepLink(argv.find((a) => a.startsWith("megabrain://")));
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function openMain(): void {
  mainWindow = createSecureWindow({
    icon: appIcon,
    preload: join(root, "dist", "preload", "preload.cjs"),
    url: `${APP_SCHEME}://${APP_HOST}/`,
    forwardConsole: !app.isPackaged && !E2E,
  });
  mainWindow.webContents.once("did-finish-load", () => setImmediate(startReleaseMonitor));
  mainWindow.on("focus", () => {
    core.setWindowFocused(true);
    if (session.token) refreshLanguage();
  });
  mainWindow.on("blur", () => {
    core.setWindowFocused(false);
  });
  mainWindow.on("closed", () => {
    uiCoalescer.dispose();
    void pagePreview.closeAll();
    mainWindow = undefined;
  });
}

void app.whenReady().then(async () => {
  app.dock?.setIcon(appIcon);
  if (!E2E) app.setAsDefaultProtocolClient("megabrain");
  secrets.attach(await initSecretStore());
  const site = await staticSite(join(root, "renderer", "out"));
  protocol.handle(APP_SCHEME, async (req) => {
    const r = await site.serve(req.url);
    return new Response(typeof r.body === "string" ? r.body : new Uint8Array(r.body), { status: r.status, headers: r.headers });
  });
  registerIpc();
  app.on("web-contents-created", (_event, contents) => {
    const activity = () => appLock.activity();
    contents.on("before-input-event", activity);
    contents.on("before-mouse-event", activity);
  });
  setInterval(() => appLock.check(), 1000).unref();
  powerMonitor.on("resume", () => void releases?.check());
  powerMonitor.on("suspend", () => appLock.lock());
  powerMonitor.on("lock-screen", () => appLock.lock());
  executor.start();
  if (E2E) (globalThis as { __mb?: unknown }).__mb = { executor, core, session, roots, approvals, oplog, pagePreview };
  openMain();
  handleDeepLink(process.argv.find((a) => a.startsWith("megabrain://")));
  // Subsequent launch: saved session — no re-authentication required.
  const [restored, cache] = await Promise.all([
    session.restore(),
    openThreadCache(join(profile, "thread-pages.sqlite"), CONFIG.gatewayUrl, secrets),
  ]);
  threadCache = cache;
  restoring = false;
  if (restored) await onSignedIn();
  else if (E2E && process.env.MB_E2E_AUTOLOGIN === "1") {
    // Only for testing without the Playwright control protocol (verifying no listening ports).
    await session.login().then(onSignedIn, () => undefined);
  } else emit({ kind: "status", status: core.status() });
});

let cursorsFlushedForQuit = false;
app.on("before-quit", (e) => {
  coding.stop();
  if (cursorsFlushedForQuit) return;
  e.preventDefault();
  cursorsFlushedForQuit = true;
  releases?.stop();
  void core
    .flushCursors(2_000)
    .catch(() => undefined)
    .finally(() => {
      app.quit();
    });
});

app.on("window-all-closed", () => {
  // Closing the app: the connection is closed while server-side tasks continue (task.cancel is not sent).
  void pagePreview.closeAll();
  core.shutdown();
  threadCache?.close();
  threadCache = undefined;
  executor.stop();
  app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) openMain();
});
