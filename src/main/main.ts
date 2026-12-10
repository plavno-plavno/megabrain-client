import { readFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Notification, protocol, safeStorage, shell, type WebContents } from "electron";
import { APPROVAL_INVOKE, MAIN_INVOKE, UI_EVENT_CHANNEL, validateInvoke, type ApprovalChannel, type MainChannel } from "../shared/ipc.js";
import type { UiEvent, UiSnapshot } from "../shared/ui.js";
import { APP_HOST, APP_ORIGIN, APP_SCHEME, staticSite } from "./app-protocol.js";
import { ApprovalQueue } from "./approvals.js";
import { ClientCore } from "./core.js";
import { fileOpLog } from "./device/oplog.js";
import { DevicePipeline } from "./device/pipeline.js";
import { ExecutorHost } from "./executor-host.js";
import { pickFilesWithFallback } from "./file-picker.js";
import { SpaceActions } from "./space-actions.js";
import { SpaceFiles, SpaceFilesError } from "./space-files.js";
import { SpacesError, SpacesService } from "./spaces.js";
import type { SpaceRole } from "../shared/spaces.js";
import { Conversations, ConversationsError } from "./conversations.js";
import { tr } from "./i18n.js";
import { LanguageService } from "./language.js";
import { fileCursorStore } from "./gateway/cursor-store.js";
import { RootsManager } from "./roots.js";
import { CortexApi, CortexError } from "./session/cortex-api.js";
import { LoginError, OidcLogin } from "./session/oidc.js";
import { deferredSecretStore, encryptedFileSecretStore, memorySecretStore, type SecretStore } from "./session/secret-store.js";
import { SessionManager } from "./session/session-manager.js";
import { createSecureWindow, openExternalSafe } from "./window.js";

if (process.env.MB_USER_DATA) app.setPath("userData", process.env.MB_USER_DATA);
app.enableSandbox();
// Linux: системный диалог выбора файлов — GTK, а не портал XDG. Портал GNOME зависает на выборе файла
// (журнал: xdg-desktop-portal-gnome убит, «Request cancelled by user»), и приложить файл нельзя.
if (process.platform === "linux") app.commandLine.appendSwitch("xdg-portal-required-version", "999");

const E2E = process.env.MB_E2E === "1";
// Один экземпляр: ссылка возврата из SSO (`megabrain://auth/callback`) приходит в уже запущенное приложение.
if (!E2E && !app.requestSingleInstanceLock()) app.exit(0);

protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

const root = app.getAppPath();
const profile = app.getPath("userData");
const CONFIG = {
  cortexUrl: process.env.MB_CORTEX_URL ?? "https://cortex.megabrain.local",
  gatewayUrl: process.env.MB_GATEWAY_URL ?? "wss://gateway.megabrain.local/v1/connect",
  // Дополнительный корневой сертификат — только для тестовых стендов, не в собранном приложении.
  gatewayCa: !app.isPackaged || E2E ? (process.env.MB_GATEWAY_CA_FILE ? readFileSync(process.env.MB_GATEWAY_CA_FILE, "utf8") : undefined) : undefined,
};

const executor = new ExecutorHost(join(root, "dist", "executor", "executor.cjs"));
let mainWindow: BrowserWindow | undefined;
let approvalWindow: BrowserWindow | undefined;

const emit = (e: UiEvent) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(UI_EVENT_CHANNEL, e);
};
const logAttach = (msg: string) => {
  if (!app.isPackaged && !E2E) console.log(msg);
};

/**
 * Хранилище ключей ОС через safeStorage (инициализируется после `app.whenReady()`, чтобы на Linux успел
 * подключиться D-Bus libsecret/kwallet и асинхронный `os_crypt_async`); без него — только память.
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
      // Тестовый «системный браузер»: проходит вход у тестового провайдера и возвращает ссылку в приложение.
      const res = await fetch(url, { redirect: "manual" });
      oidc.deliver(res.headers.get("location") ?? "");
      return;
    }
    await shell.openExternal(url);
  },
});

// Язык интерфейса: профиль в cortex, до входа — последний известный, иначе язык ОС. Смена — событием окнам.
const language = new LanguageService({
  file: join(profile, "language.json"),
  osLocale: () => app.getLocale(),
  fetchProfile: () => {
    const token = session.token;
    return token ? cortex.getSettings(token).then((r) => r.language) : undefined;
  },
  onChange: () => {
    emit({ kind: "language", ...language.view() });
    if (approvalWindow && !approvalWindow.isDestroyed()) {
      approvalWindow.setTitle(tr("Согласование — megabrain"));
      approvalWindow.webContents.send("approval.changed");
    }
  },
});
let languageCheckedAt = 0;
/** Язык мог смениться в профиле (веб-консоль, другое устройство): проверка при возврате в окно, не чаще раза в минуту. */
const refreshLanguage = (force = false) => {
  if (!force && Date.now() - languageCheckedAt < 60_000) return;
  languageCheckedAt = Date.now();
  void language.refresh();
};

let lastPolicy = "";
const secrets = deferredSecretStore();
const session = new SessionManager({
  secrets,
  deviceIds: secrets,
  cortex,
  oidc,
  device: { name: hostname(), platform: process.platform },
  onChange: (s) => {
    const policy = JSON.stringify(s.policy ?? null);
    if (policy !== lastPolicy) {
      lastPolicy = policy;
      // Изменённая политика: повторный client.hello с актуальными папками и инструментами.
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

const canDecideApproval = (a: { spaceId?: string }): boolean => {
  if (!a.spaceId) return true;
  return spacesService.roleOf(a.spaceId) !== "viewer";
};

const approvals = new ApprovalQueue(
  {
    show: () => {
      if (approvalWindow && !approvalWindow.isDestroyed()) {
        approvalWindow.webContents.send("approval.changed");
        approvalWindow.focus();
        return;
      }
      approvalWindow = createSecureWindow({
        preload: join(root, "dist", "preload", "approval-preload.cjs"),
        url: `${APP_SCHEME}://${APP_HOST}/approval`,
        width: 560,
        height: 600,
        title: tr("Согласование — megabrain"),
        ...(mainWindow ? { parent: mainWindow } : {}),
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

// Файлы пространства: запросы идут по соединению со шлюзом, сам файл читает исполнитель.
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
});

// Диалоги пользователя: смену текущего диалога (здесь или на другом устройстве) показывает лента.
let refreshing: Promise<void> | undefined;
let refreshAgain = false;
/** Показать текущий диалог с сервера; повторные события во время запроса сливаются в один повтор. */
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

const spacesService: SpacesService = new SpacesService({
  cortex,
  token: () => session.token,
  send: (m) => core.sendRequest(m),
  onSpaceRevoked: (notice) => core.revokeSpace(notice.spaceId, notice.reason, notice.role),
});

const core: ClientCore = new ClientCore({
  files: spaceFiles,
  conversations,
  spaces: spacesService,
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
  gatewayUrl: CONFIG.gatewayUrl,
  ...(CONFIG.gatewayCa ? { gatewayCa: CONFIG.gatewayCa } : {}),
  session,
  cursorFor: (a) => fileCursorStore(join(profile, `cursor-${Buffer.from(`${a.tenant}:${a.userId}`).toString("base64url")}`)),
  platform: {
    notify: (title, body) => {
      if (!Notification.isSupported()) return;
      const n = new Notification({ title, body });
      n.on("click", () => {
        mainWindow?.show();
        mainWindow?.focus();
      });
      n.show();
    },
    isFocused: () => mainWindow?.isFocused() === true,
    emit,
    showApproval: (a) => approvals.addServer(a),
    closeApproval: (id) => approvals.remove(id),
  },
  roots: { announced: () => roots.effective().map((r) => ({ id: r.id, name: r.name, path: r.path })) },
  device: pipeline,
});

/** Сессия действует: папки этой учётной записи, приём вызовов, соединение. */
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
    roots: roots.list(),
    filesEnabled: roots.filesEnabled,
  };
}

const handlers = new Map<string, (args: unknown) => unknown>();
export function handle<C extends MainChannel>(channel: C, fn: (args: unknown) => unknown): void {
  handlers.set(channel, fn);
}
const first = <T>(args: unknown) => (args as [T])[0];

handle("session.login", async () => {
  try {
    await session.login();
    await onSignedIn();
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e instanceof LoginError ? { kind: e.kind, message: e.message } : { kind: "failed", message: "Не удалось войти" } };
  }
});
handle("session.logout", async () => {
  approvals.clear();
  await core.logout();
  roots.setAccount(undefined);
  return { ok: true };
});
handle("state.get", () => snapshot());
handle("dialog.send", (a) => {
  const m = first<{ text: string; attachments?: string[]; spaceId?: string; threadId?: string; mentions?: string[] }>(a);
  return core.sendMessage(
    m.text,
    m.attachments,
    m.spaceId && m.threadId ? { spaceId: m.spaceId, threadId: m.threadId, mentions: m.mentions } : undefined,
  );
});
/** Файловая операция для интерфейса: результат или код ошибки (без исключения в renderer). */
const fileResult = async <T>(fn: () => Promise<T>) => {
  try {
    return { ok: true as const, value: await fn() };
  } catch (e) {
    const code = e instanceof SpaceFilesError || e instanceof ConversationsError || e instanceof SpacesError || e instanceof CortexError ? e.code : "failed";
    return { ok: false as const, error: { code, message: e instanceof Error ? e.message : "failed" } };
  }
};
handle("space.list", (a) => {
  const m = first<{ prefix?: string; spaceId?: string }>(a);
  return fileResult(() => spaceFiles.list(m.prefix, m.spaceId));
});
handle("space.attachPick", (a) => {
  const opt = Array.isArray(a) && a.length > 0 ? first<{ spaceId?: string; streamKey?: string }>(a) : undefined;
  logAttach(`[attach] ipc space.attachPick space=${Boolean(opt?.spaceId)} stream=${Boolean(opt?.streamKey)}`);
  return spaceActions.attachPicked(opt);
});
handle("space.attachPaths", (a) => {
  const m = first<{ paths: string[]; spaceId?: string; streamKey?: string }>(a);
  logAttach(`[attach] ipc space.attachPaths count=${m.paths.length} space=${Boolean(m.spaceId)} stream=${Boolean(m.streamKey)}`);
  return spaceActions.attachPaths(m.paths, {
    ...(m.spaceId ? { spaceId: m.spaceId } : {}),
    ...(m.streamKey ? { streamKey: m.streamKey } : {}),
  });
});
handle("space.attachBuffers", (a) => {
  const m = first<{ files: { name: string; data: Uint8Array }[]; spaceId?: string; streamKey?: string }>(a);
  logAttach(`[attach] ipc space.attachBuffers count=${m.files.length} space=${Boolean(m.spaceId)} stream=${Boolean(m.streamKey)}`);
  return spaceActions.attachBuffers(m.files, {
    ...(m.spaceId ? { spaceId: m.spaceId } : {}),
    ...(m.streamKey ? { streamKey: m.streamKey } : {}),
  });
});
handle("space.open", (a) => {
  const m = first<{ path: string; spaceId?: string }>(a);
  return fileResult(() => spaceActions.open(m.path, m.spaceId));
});
handle("space.readMarkdown", (a) => {
  const m = first<{ path: string; spaceId?: string }>(a);
  return fileResult(() => spaceActions.readMarkdown(m.path, m.spaceId));
});
handle("space.readText", (a) => {
  const m = first<{ path: string; spaceId?: string }>(a);
  return fileResult(() => spaceActions.readText(m.path, m.spaceId));
});
handle("space.writeText", (a) => {
  const m = first<{ path: string; content: string; spaceId?: string }>(a);
  return fileResult(() => spaceActions.writeText(m.path, m.content, m.spaceId));
});
handle("space.save", (a) => {
  const m = first<{ path: string; spaceId?: string }>(a);
  return fileResult(() => spaceActions.save(m.path, m.spaceId));
});
handle("space.delete", (a) => {
  const m = first<{ path: string; spaceId?: string }>(a);
  return fileResult(() => spaceFiles.delete(m.path, m.spaceId));
});
handle("conversations.list", () => fileResult(() => conversations.list()));
handle("conversations.switch", (a) =>
  fileResult(async () => {
    const id = first<{ conversationId?: string }>(a).conversationId;
    const r = await conversations.switchTo(id);
    core.showConversation(r.messages);
    return { conversationId: r.conversationId };
  }),
);
handle("dialog.retry", (a) => {
  const m = first<{ clientMessageId: string; streamKey?: string }>(a);
  return core.retryMessage(m.clientMessageId, m.streamKey);
});
handle("spaces.list", () => fileResult(() => spacesService.listSpaces()));
handle("spaces.get", (a) => fileResult(() => spacesService.getSpace(first<{ spaceId: string }>(a).spaceId)));
handle("spaces.create", (a) =>
  fileResult(async () => {
    const created = await spacesService.createSpace(first<{ title: string; description?: string }>(a));
    emit({ kind: "spaces.updated", spaceId: created.id });
    return created;
  }),
);
handle("spaces.members.list", (a) => fileResult(() => spacesService.listMembers(first<{ spaceId: string }>(a).spaceId)));
handle("spaces.members.add", (a) =>
  fileResult(() => {
    const m = first<{ spaceId: string; subjectId: string; role: SpaceRole }>(a);
    return spacesService.addMember(m.spaceId, m.subjectId, m.role);
  }),
);
handle("spaces.members.updateRole", (a) =>
  fileResult(() => {
    const m = first<{ spaceId: string; userId: string; role: SpaceRole }>(a);
    return spacesService.updateMemberRole(m.spaceId, m.userId, m.role);
  }),
);
handle("spaces.members.remove", (a) =>
  fileResult(() => {
    const m = first<{ spaceId: string; userId: string }>(a);
    return spacesService.removeMember(m.spaceId, m.userId);
  }),
);
handle("spaces.roster.get", (a) => fileResult(() => spacesService.getRoster(first<{ spaceId: string }>(a).spaceId)));
handle("spaces.directory", (a) => {
  const req = Array.isArray(a) && a.length > 0 ? first<{ q?: string; departmentId?: number }>(a) : undefined;
  return fileResult(() => spacesService.getDirectory(req));
});
handle("threads.list", (a) => fileResult(() => spacesService.listThreads(first<{ spaceId: string }>(a).spaceId)));
handle("threads.create", (a) =>
  fileResult(() => {
    const m = first<{ spaceId: string; title: string }>(a);
    return spacesService.createThread(m.spaceId, m.title);
  }),
);
handle("threads.open", (a) =>
  fileResult(() => {
    const m = first<{ spaceId: string; threadId: string }>(a);
    return core.subscribeThread(m.spaceId, m.threadId);
  }),
);
handle("threads.close", (a) =>
  fileResult(async () => {
    const m = first<{ spaceId: string; threadId: string }>(a);
    core.unsubscribeThread(m.spaceId, m.threadId);
  }),
);
handle("artifacts.pin", (a) =>
  fileResult(() =>
    spacesService.pinArtifact(
      first<{ spaceId: string; path: string; pinned: boolean; artifactId?: string; threadId?: string; tags?: string[] }>(a),
    ),
  ),
);
handle("task.cancel", (a) => core.cancelTask(first<{ taskId: string }>(a).taskId));
handle("roots.pick", () => roots.pick());
handle("roots.close", (a) => roots.close(first<{ rootId: string }>(a).rootId));
handle("files.setEnabled", (a) => {
  const on = first<{ enabled: boolean }>(a).enabled;
  // Выключение доступа к файлам прерывает идущие вызовы.
  if (!on) {
    pipeline.abortAll("files disabled");
    pipeline.reopen();
  }
  roots.setFilesEnabled(on);
  return on;
});
handle("opslog.list", () => oplog.list());
const withToken = async <T>(fn: (token: string) => Promise<T>) => {
  const token = session.token;
  if (!token) return { ok: false as const, error: { code: "signed_out", message: "Войдите в учётную запись" } };
  try {
    return { ok: true as const, value: await fn(token) };
  } catch (e) {
    const err = e instanceof CortexError ? e : undefined;
    return {
      ok: false as const,
      error: {
        code: err?.code ?? "failed",
        message: err?.message ?? "Не удалось выполнить запрос",
        ...(err?.attemptsLeft !== undefined ? { attemptsLeft: err.attemptsLeft } : {}),
      },
    };
  }
};
handle("settings.getNotifications", () => withToken((t) => cortex.getNotifications(t)));
handle("settings.saveNotifications", (a) => withToken((t) => cortex.saveNotifications(t, first<{ channel: "email" | "whatsapp" }>(a))));
// Мастер уведомлений: вход в ящик открывается в системном браузере, окно приложения не уходит со своего интерфейса.
handle("settings.connectMailbox", (a) =>
  withToken(async (t) => {
    const p = first<{ provider: string }>(a).provider;
    if (p !== "google" && p !== "microsoft") throw new CortexError(400, "invalid_provider", "unknown mail provider");
    const { url } = await cortex.startMailbox(t, p);
    if (!openExternalSafe(url)) throw new CortexError(400, "invalid_url", "cannot open the sign-in page");
    return true;
  }),
);
handle("settings.disconnectMailbox", () => withToken((t) => cortex.disconnectMailbox(t)));
handle("settings.startPhoneVerification", (a) => withToken((t) => cortex.startPhoneVerification(t, String(first<{ phone: string }>(a).phone ?? ""))));
handle("settings.confirmPhone", (a) => {
  const { verificationId, code } = first<{ verificationId: string; code: string }>(a);
  return withToken((t) => cortex.confirmPhone(t, String(verificationId ?? ""), String(code ?? "")));
});
handle("settings.removePhone", () => withToken((t) => cortex.removePhone(t)));
handle("settings.testNotification", () => withToken((t) => cortex.requestTestNotification(t)));
handle("settings.getLanguage", () => language.view());
handle("approval.open", (a) => {
  const id = first<{ requestId: string }>(a).requestId;
  const pending = core.pendingApprovals().find((x) => x.requestId === id);
  if (!pending || !canDecideApproval(pending)) return false;
  approvals.reopen(pending);
  return true;
});
handle("link.open", (a) => openExternalSafe(first<{ url: string }>(a).url));

const approvalHandlers: Record<ApprovalChannel, (args: unknown) => unknown> = {
  "approval.current": () => approvals.current(),
  "approval.decide": (a) => approvals.decide(first<{ decision: "approve" | "reject" }>(a).decision),
  "approval.language": () => language.language,
};

/** Страница приложения: `app://ui/...` (у нестандартной для Node схемы `origin` равен "null", поэтому сверяются схема и хост). */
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
      // Вызовы принимаются только от главного окна приложения.
      if (!fromApp(e.sender, e.senderFrame?.url) || e.sender.id !== mainWindow?.webContents.id) throw new Error("forbidden sender");
      const parsed = validateInvoke(MAIN_INVOKE, channel, args);
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`not available: ${channel}`);
      return fn(parsed);
    });
  }
  for (const channel of Object.keys(APPROVAL_INVOKE) as ApprovalChannel[]) {
    ipcMain.handle(channel, async (e, ...args: unknown[]) => {
      // Решение принимается только из окна согласования.
      if (!fromApp(e.sender, e.senderFrame?.url) || e.sender.id !== approvalWindow?.webContents.id) throw new Error("forbidden sender");
      return approvalHandlers[channel](validateInvoke(APPROVAL_INVOKE, channel, args));
    });
  }
}

/** Ссылка возврата из SSO. */
function handleDeepLink(url: string | undefined): void {
  if (!url?.startsWith("megabrain://auth/callback")) return;
  const accepted = oidc.deliver(url);
  // Диагностика входа без значений кода и state.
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
    preload: join(root, "dist", "preload", "preload.cjs"),
    url: `${APP_SCHEME}://${APP_HOST}/`,
    forwardConsole: !app.isPackaged && !E2E,
  });
  mainWindow.on("focus", () => {
    if (session.token) refreshLanguage();
  });
  mainWindow.on("closed", () => {
    mainWindow = undefined;
  });
}

void app.whenReady().then(async () => {
  if (!E2E) app.setAsDefaultProtocolClient("megabrain");
  secrets.attach(await initSecretStore());
  const site = await staticSite(join(root, "renderer", "out"));
  protocol.handle(APP_SCHEME, async (req) => {
    const r = await site.serve(req.url);
    return new Response(typeof r.body === "string" ? r.body : new Uint8Array(r.body), { status: r.status, headers: r.headers });
  });
  registerIpc();
  executor.start();
  if (E2E) (globalThis as { __mb?: unknown }).__mb = { executor, core, session, roots, approvals, oplog };
  openMain();
  handleDeepLink(process.argv.find((a) => a.startsWith("megabrain://")));
  // Повторный запуск: сохранённая сессия — без нового входа.
  if (await session.restore()) await onSignedIn();
  else if (E2E && process.env.MB_E2E_AUTOLOGIN === "1") {
    // Только для теста без управляющего протокола Playwright (проверка отсутствия слушающих портов).
    await session.login().then(onSignedIn, () => undefined);
  } else emit({ kind: "status", status: core.status() });
});

app.on("window-all-closed", () => {
  // Закрытие приложения: соединение закрывается, задачи на сервере продолжаются (task.cancel не отправляется).
  core.shutdown();
  executor.stop();
  app.quit();
});

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) openMain();
});
