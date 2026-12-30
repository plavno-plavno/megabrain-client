import { contextBridge, ipcRenderer } from "electron";

// Approval window: read-only view of the current request and user decision (design, decision 3).
const api = {
  current: () => ipcRenderer.invoke("approval.current"),
  decide: (decision: "approve" | "reject", requestId: string) => ipcRenderer.invoke("approval.decide", { decision, requestId }),
  language: () => ipcRenderer.invoke("approval.language"),
  /** Queue changed (new request or current one dismissed) or language changed. */
  onChange: (listener: () => void): (() => void) => {
    const h = () => listener();
    ipcRenderer.on("approval.changed", h);
    return () => ipcRenderer.removeListener("approval.changed", h);
  },
};

export type ApprovalApi = typeof api;
contextBridge.exposeInMainWorld("megabrainApproval", api);
