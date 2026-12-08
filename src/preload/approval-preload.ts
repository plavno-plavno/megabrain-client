import { contextBridge, ipcRenderer } from "electron";

// Окно согласования: только чтение текущего запроса и решение пользователя (design, решение 3).
const api = {
  current: () => ipcRenderer.invoke("approval.current"),
  decide: (decision: "approve" | "reject") => ipcRenderer.invoke("approval.decide", { decision }),
  language: () => ipcRenderer.invoke("approval.language"),
  /** Очередь изменилась (новый запрос или снятие текущего) или сменился язык. */
  onChange: (listener: () => void): (() => void) => {
    const h = () => listener();
    ipcRenderer.on("approval.changed", h);
    return () => ipcRenderer.removeListener("approval.changed", h);
  },
};

export type ApprovalApi = typeof api;
contextBridge.exposeInMainWorld("megabrainApproval", api);
