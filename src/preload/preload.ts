import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";

// Фиксированный набор методов для renderer'а (design, решение 2). Каналы — только из этого файла;
// main дополнительно проверяет каждый вызов по схеме (src/shared/ipc.ts).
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

async function attachDroppedFiles(files: File[], space?: { spaceId?: string; streamKey?: string }): Promise<string[]> {
  const target = {
    ...(space?.spaceId ? { spaceId: space.spaceId } : {}),
    ...(space?.streamKey ? { streamKey: space.streamKey } : {}),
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
    const data = new Uint8Array(await f.arrayBuffer());
    if (data.byteLength <= 50 * 1024 * 1024) {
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
  login: () => invoke("session.login"),
  logout: () => invoke("session.logout"),
  getState: () => invoke("state.get"),
  sendMessage: (text: string, attachments?: string[], space?: { spaceId?: string; threadId?: string; mentions?: string[] }) =>
    invoke("dialog.send", { text, ...(attachments?.length ? { attachments } : {}), ...(space?.spaceId ? { spaceId: space.spaceId } : {}), ...(space?.threadId ? { threadId: space.threadId } : {}), ...(space?.mentions?.length ? { mentions: space.mentions } : {}) }),
  listSpace: (prefix?: "inbox/" | "docs/" | "artifacts/", spaceId?: string) =>
    invoke("space.list", { ...(prefix ? { prefix } : {}), ...(spaceId ? { spaceId } : {}) }),
  attachFiles: (space?: { spaceId?: string; streamKey?: string }) =>
    space?.spaceId || space?.streamKey ? invoke("space.attachPick", space) : invoke("space.attachPick"),
  /** Перетащенные или вставленные файлы: путь берётся из File, а при его отсутствии — байты буфера. */
  attachDropped: (files: File[], space?: { spaceId?: string; streamKey?: string }) => attachDroppedFiles(files, space),
  openSpaceFile: (path: string, spaceId?: string) => invoke("space.open", { path, ...(spaceId ? { spaceId } : {}) }),
  readSpaceMarkdown: (path: string, spaceId?: string) => invoke("space.readMarkdown", { path, ...(spaceId ? { spaceId } : {}) }),
  readSpaceText: (path: string, spaceId?: string) => invoke("space.readText", { path, ...(spaceId ? { spaceId } : {}) }),
  writeSpaceText: (path: string, content: string, spaceId?: string) =>
    invoke("space.writeText", { path, content, ...(spaceId ? { spaceId } : {}) }),
  listConversations: () => invoke("conversations.list"),
  /** Сделать диалог текущим; без идентификатора — начать новый. */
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
  pinArtifact: (req: { spaceId: string; path: string; pinned: boolean; artifactId?: string; threadId?: string; tags?: string[] }) =>
    invoke("artifacts.pin", req),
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
  getLanguage: () => invoke("settings.getLanguage"),
  openApproval: (requestId: string) => invoke("approval.open", { requestId }),
  openLink: (url: string) => invoke("link.open", { url }),
  onEvent: (listener: (event: unknown) => void): (() => void) => {
    const handler = (_e: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on("ui.event", handler);
    return () => ipcRenderer.removeListener("ui.event", handler);
  },
};

export type MegabrainApi = typeof api;
contextBridge.exposeInMainWorld("megabrain", api);
