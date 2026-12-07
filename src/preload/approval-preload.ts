import { contextBridge, ipcRenderer } from "electron";

// Окно согласования: только чтение текущего запроса и решение пользователя (design, решение 3).
const api = {
  current: () => ipcRenderer.invoke("approval.current"),
  decide: (decision: "approve" | "reject") => ipcRenderer.invoke("approval.decide", { decision }),
};

export type ApprovalApi = typeof api;
contextBridge.exposeInMainWorld("megabrainApproval", api);
