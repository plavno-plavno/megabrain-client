import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";

// Fixed set of methods for the renderer (design, decision 2). Channels must come only from this file;
// main additionally validates every call against the schema (src/shared/ipc.ts).
const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => ipcRenderer.invoke(channel, ...args);

const MIME_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
  "text/markdown": ".md",
  "application/json": ".json",
  "text/csv": ".csv",
  "text/plain": ".txt",
};

function fallbackFileName(file: File, index: number): string {
  const raw = file.name.trim();
  if (raw && /\.[a-z0-9]{1,20}$/i.test(raw)) return raw;
  const ext = MIME_EXT[file.type.toLowerCase()] ?? "";
  const base = raw || `pasted-file-${index + 1}`;
  return ext && !base.toLowerCase().endsWith(ext) ? `${base}${ext}` : base;
}

const MAX_DROPPED_FILE_BYTES = 50 * 1024 * 1024;

async function attachDroppedFiles(files: File[], space?: { spaceId?: string; streamKey?: string; originThreadId?: string }): Promise<string[]> {
  const target = {
    ...(space?.spaceId ? { spaceId: space.spaceId } : {}),
    ...(space?.streamKey ? { streamKey: space.streamKey } : {}),
    ...(space?.originThreadId ? { originThreadId: space.originThreadId } : {}),
  };
  const paths: string[] = [];
  const buffers: { name: string; data: Uint8Array }[] = [];
  for (const [i, f] of files.slice(0, 10).entries()) {
    let localPath: string;
    try {
      localPath = webUtils.getPathForFile(f);
    } catch {
      localPath = "";
    }
    if (localPath.length > 0) {
      paths.push(localPath);
      continue;
    }
    if (typeof f.size === "number" && f.size > MAX_DROPPED_FILE_BYTES) {
      continue;
    }
    const data = new Uint8Array(await f.arrayBuffer());
    if (data.byteLength <= MAX_DROPPED_FILE_BYTES) {
      buffers.push({ name: fallbackFileName(f, i), data });
    }
  }
  const ids: string[] = [];
  if (paths.length > 0) {
    ids.push(...((await invoke("space.attachPaths", { paths, ...target })) as string[]));
  }
  if (buffers.length > 0) {
    ids.push(...((await invoke("space.attachBuffers", { files: buffers, ...target })) as string[]));
  }
  return ids;
}

const api = {
  lockState: () => invoke("lock.state"),
  lockNow: () => invoke("lock.now"),
  unlock: (password: string) => invoke("lock.unlock", password),
  setLock: (password: string, next: string, minutes: number) => invoke("lock.setup", { password, next, minutes }),
  onLock: (callback: (state: unknown) => void) => {
    const fn = (_e: IpcRendererEvent, state: unknown) => callback(state);
    ipcRenderer.on("lock.changed", fn);
    return () => ipcRenderer.removeListener("lock.changed", fn);
  },
  login: () => invoke("session.login"),
  logout: () => invoke("session.logout"),
  getState: () => invoke("state.get"),
  getClientUpdate: () => invoke("update.get"),
  restartForUpdate: (version: string) => invoke("update.restart", version),
  sendMessage: (text: string, attachments?: string[], space?: { spaceId?: string; threadId?: string; mentions?: string[] }) =>
    invoke("dialog.send", { text, ...(attachments?.length ? { attachments } : {}), ...(space?.spaceId ? { spaceId: space.spaceId } : {}), ...(space?.threadId ? { threadId: space.threadId } : {}), ...(space?.mentions?.length ? { mentions: space.mentions } : {}) }),
  listSpace: (prefix?: "inbox/" | "docs/" | "artifacts/", spaceId?: string) =>
    invoke("space.list", { ...(prefix ? { prefix } : {}), ...(spaceId ? { spaceId } : {}) }),
  attachFiles: (space?: { spaceId?: string; streamKey?: string; originThreadId?: string }) =>
    space?.spaceId || space?.streamKey || space?.originThreadId ? invoke("space.attachPick", space) : invoke("space.attachPick"),
  /** Dropped or pasted files: uses the path from File, or buffer bytes if unavailable. */
  attachDropped: (files: File[], space?: { spaceId?: string; streamKey?: string; originThreadId?: string }) => attachDroppedFiles(files, space),
  openSpaceFile: (path: string, spaceId?: string) => invoke("space.open", { path, ...(spaceId ? { spaceId } : {}) }),
  readSpaceMarkdown: (path: string, spaceId?: string) => invoke("space.readMarkdown", { path, ...(spaceId ? { spaceId } : {}) }),
  readSpaceText: (path: string, spaceId?: string) => invoke("space.readText", { path, ...(spaceId ? { spaceId } : {}) }),
  readSpacePreview: (path: string, spaceId?: string) => invoke("space.readPreview", { path, ...(spaceId ? { spaceId } : {}) }),
  readSpaceBlocks: (path: string, spaceId?: string, opts?: { sourceScope?: string; versionId?: string; threadId?: string; conversationId?: string }) =>
    invoke("space.readBlocks", {
      path,
      ...(spaceId ? { spaceId } : {}),
      ...(opts?.sourceScope ? { sourceScope: opts.sourceScope } : {}),
      ...(opts?.versionId ? { versionId: opts.versionId } : {}),
      ...(opts?.threadId ? { threadId: opts.threadId } : {}),
      ...(opts?.conversationId ? { conversationId: opts.conversationId } : {}),
    }),
  readSpaceTable: (path: string, spaceId?: string, opts?: { sourceScope?: string; versionId?: string; threadId?: string; conversationId?: string }) =>
    invoke("space.readTable", {
      path,
      ...(spaceId ? { spaceId } : {}),
      ...(opts?.sourceScope ? { sourceScope: opts.sourceScope } : {}),
      ...(opts?.versionId ? { versionId: opts.versionId } : {}),
      ...(opts?.threadId ? { threadId: opts.threadId } : {}),
      ...(opts?.conversationId ? { conversationId: opts.conversationId } : {}),
    }),
  listContexts: (req?: { spaceId?: string; includeShared?: boolean }) => invoke("contexts.list", ...(req ? [req] : [])),
  getActiveContexts: (req?: { spaceId?: string; threadId?: string; conversationId?: string }) => invoke("contexts.active", ...(req ? [req] : [])),
  getContext: (req: { contextId: string; spaceId?: string; threadId?: string; conversationId?: string }) => invoke("contexts.get", req),
  createContext: (req: { spaceId?: string; name: string; description?: string; threadId?: string; members?: unknown[] }) => invoke("contexts.create", req),
  updateContext: (req: { contextId: string; spaceId?: string; name?: string; description?: string; archive?: boolean }) => invoke("contexts.update", req),
  addContextMembers: (req: { contextId: string; spaceId?: string; members: unknown[] }) => invoke("contexts.addMembers", req),
  removeContextMember: (req: { contextId: string; spaceId?: string; refType: string; refScope: string; refId: string }) => invoke("contexts.removeMember", req),
  shareContext: (req: { contextId: string; spaceId?: string; mode: "live" | "snapshot"; targetType: string; targetId: string; expiresAt?: string }) => invoke("contexts.share", req),
  revokeContextShare: (req: { contextId: string; shareId: string; spaceId?: string }) => invoke("contexts.revokeShare", req),
  writeSpaceText: (path: string, content: string, spaceId?: string) =>
    invoke("space.writeText", { path, content, ...(spaceId ? { spaceId } : {}) }),
  messageAction: (input:import("../shared/interactions.js").ActionInput)=>invoke("conversations.action",input),
  listConversations: () => invoke("conversations.list"),
  /** Switches to the given conversation; starts a new one if no ID is provided. */
  switchConversation: (conversationId?: string) => invoke("conversations.switch", conversationId ? { conversationId } : {}),
  saveSpaceFile: (path: string, spaceId?: string) => invoke("space.save", { path, ...(spaceId ? { spaceId } : {}) }),
  deleteSpaceFile: (path: string, spaceId?: string) => invoke("space.delete", { path, ...(spaceId ? { spaceId } : {}) }),
  retryMessage: (clientMessageId: string, streamKey?: string) =>
    invoke("dialog.retry", { clientMessageId, ...(streamKey ? { streamKey } : {}) }),
  listSpaces: () => invoke("spaces.list"),
  getSpace: (spaceId: string) => invoke("spaces.get", { spaceId }),
  createSpace: (req: { title: string; description?: string }) => invoke("spaces.create", req),
  listSpaceMembers: (spaceId: string) => invoke("spaces.members.list", { spaceId }),
  addSpaceMember: (req: { spaceId: string; subjectType?: "user"; subjectId: string; role: "owner" | "editor" | "viewer" }) =>
    invoke("spaces.members.add", { spaceId: req.spaceId, subjectType: "user", subjectId: req.subjectId, role: req.role }),
  updateSpaceMemberRole: (req: { spaceId: string; userId: string; role: "owner" | "editor" | "viewer" }) =>
    invoke("spaces.members.updateRole", req),
  removeSpaceMember: (req: { spaceId: string; userId: string }) => invoke("spaces.members.remove", req),
  getSpaceRoster: (spaceId: string) => invoke("spaces.roster.get", { spaceId }),
  listSpaceDirectory: (req?: { q?: string; departmentId?: number }) => invoke("spaces.directory", ...(req ? [req] : [])),
  listThreads: (spaceId: string) => invoke("threads.list", { spaceId }),
  createThread: (req: { spaceId: string; title: string }) => invoke("threads.create", req),
  openThread: (req: { spaceId: string; threadId: string }) => invoke("threads.open", req),
  closeThread: (req: { spaceId: string; threadId: string }) => invoke("threads.close", req),
  deleteThread: (req: { spaceId: string; threadId: string }) => invoke("threads.delete", req),
  syncUnread: () => invoke("spaces.unreadSync"),
  markThreadRead: (req: { spaceId: string; threadId: string; seq: number }) => invoke("threads.markRead", req),
  listThreadReaders: (req: { spaceId: string; threadId: string; seq: number }) => invoke("threads.readers", req),
  setThreadNotifyMode: (req: { spaceId: string; threadId: string; mode: "all" | "mentions" | "muted" }) =>
    invoke("threads.setNotifyMode", req),
  setActiveView: (req: { focused: boolean; screen: string; spaceId?: string; threadId?: string }) => invoke("ui.setActiveView", req),
  pinArtifact: (req: { spaceId: string; path: string; pinned: boolean; artifactId?: string; threadId?: string; tags?: string[] }) =>
    invoke("artifacts.pin", req),
  listRecurring: (page: number) => invoke("recurring.list", page),
  controlRecurring: (input: import("../shared/recurring.js").TaskCommand) => invoke("recurring.control", input),
  cancelTask: (taskId: string) => invoke("task.cancel", { taskId }),
  pickFolder: () => invoke("roots.pick"),
  closeFolder: (rootId: string) => invoke("roots.close", { rootId }),
  setFilesEnabled: (enabled: boolean) => invoke("files.setEnabled", { enabled }),
  listOperations: () => invoke("opslog.list"),
  getNotificationSettings: () => invoke("settings.getNotifications"),
  saveNotificationSettings: (s: { channel: "email" | "whatsapp" }) => invoke("settings.saveNotifications", s),
  connectMailbox: (provider: "google" | "microsoft") => invoke("settings.connectMailbox", { provider }),
  disconnectMailbox: () => invoke("settings.disconnectMailbox"),
  startPhoneVerification: (phone: string) => invoke("settings.startPhoneVerification", { phone }),
  confirmPhone: (verificationId: string, code: string) => invoke("settings.confirmPhone", { verificationId, code }),
  removePhone: () => invoke("settings.removePhone"),
  requestTestNotification: () => invoke("settings.testNotification"),
  setAvatar: (avatar: string | null) => invoke("settings.setAvatar", avatar),
  setLanguage: (language: string) => invoke("settings.setLanguage", language),
  getLanguage: () => invoke("settings.getLanguage"),
  openApproval: (requestId: string) => invoke("approval.open", { requestId }),
  connectors: (command: Record<string, unknown>, space?: string) => invoke("connectors.command", { command, space }),
  openLink: (url: string) => invoke("link.open", { url }),
  openPagePreview: (req: { path: string; spaceId?: string; expectedSha256?: string; reportPath?: string }) =>
    invoke("pagePreview.open", req),
  setPagePreviewBounds: (req: { previewId: string; bounds: { x: number; y: number; width: number; height: number; slideX?: number } }) =>
    invoke("pagePreview.setBounds", req),
  setPagePreviewVisible: (req: { previewId: string; visible: boolean }) => invoke("pagePreview.setVisible", req),
  reloadPagePreview: (previewId: string) => invoke("pagePreview.reload", { previewId }),
  focusPagePreview: (previewId: string) => invoke("pagePreview.focus", { previewId }),
  closePagePreview: (previewId: string) => invoke("pagePreview.close", { previewId }),
  readPageSource: (path: string, spaceId?: string) => invoke("pagePreview.readSource", { path, ...(spaceId ? { spaceId } : {}) }),
  readPageReport: (path: string, spaceId?: string) => invoke("pagePreview.readReport", { path, ...(spaceId ? { spaceId } : {}) }),
  openPageInBrowser: (req: { path: string; spaceId?: string; confirmed: true }) => invoke("pagePreview.openInBrowser", req),
  readPageThumbnail: (path: string, spaceId?: string) =>
    invoke("pagePreview.readThumbnail", { path, ...(spaceId ? { spaceId } : {}) }),
  searchWorkspace: (req: { query: string; types?: readonly string[]; spaceId?: string; limit?: number; offset?: number }) =>
    invoke("search.query", req),
  getSearchContext: (req: { scope: "personal" | "space"; spaceId?: string; conversationId?: string; threadId?: string; messageId: string; seq?: number; radius?: number }) =>
    invoke("search.context", req),
  readDocx: (path: string, spaceId?: string) => invoke("files.readDocx", { path, ...(spaceId ? { spaceId } : {}) }),
  writeDocx: (req: { path: string; blueprint: unknown; expectedSha256?: string; spaceId?: string }) => invoke("files.writeDocx", req),
  createDocx: (req: { name: string; title?: string; template?: string; spaceId?: string }) => invoke("files.createDocx", req),
  getQuotas: () => invoke("quotas.get"),
  onEvent: (listener: (event: unknown) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on("ui.event", handler);
    return () => ipcRenderer.removeListener("ui.event", handler);
  },
};

export type MegabrainApi = typeof api;
contextBridge.exposeInMainWorld("megabrain", api);
