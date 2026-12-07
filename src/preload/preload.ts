import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

// Фиксированный набор методов для renderer'а (design, решение 2). Каналы — только из этого файла;
// main дополнительно проверяет каждый вызов по схеме (src/shared/ipc.ts).
const invoke = (channel: string, ...args: unknown[]): Promise<unknown> => ipcRenderer.invoke(channel, ...args);

const api = {
  login: () => invoke("session.login"),
  logout: () => invoke("session.logout"),
  getState: () => invoke("state.get"),
  sendMessage: (text: string) => invoke("dialog.send", { text }),
  retryMessage: (clientMessageId: string) => invoke("dialog.retry", { clientMessageId }),
  cancelTask: (taskId: string) => invoke("task.cancel", { taskId }),
  pickFolder: () => invoke("roots.pick"),
  closeFolder: (rootId: string) => invoke("roots.close", { rootId }),
  setFilesEnabled: (enabled: boolean) => invoke("files.setEnabled", { enabled }),
  listOperations: () => invoke("opslog.list"),
  getNotificationSettings: () => invoke("settings.getNotifications"),
  saveNotificationSettings: (s: { phone: string | null; channel: "email" | "whatsapp" }) => invoke("settings.saveNotifications", s),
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
