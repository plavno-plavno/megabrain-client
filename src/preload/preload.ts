import { createClientApi } from "../shared/client-api.js";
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

const api = createClientApi({
  invoke,
  attachDroppedFiles,
  subscribe(channel, listener) {
    const handler = (_e: IpcRendererEvent, payload: unknown) => listener(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
});

export type MegabrainApi = typeof api;
contextBridge.exposeInMainWorld("megabrain", api);
