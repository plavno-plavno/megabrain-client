import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MegabrainApi } from "./preload.js";

const mockInvoke = vi.fn();
const mockGetPathForFile = vi.fn();
let exposedApi: MegabrainApi | undefined;

vi.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: (_key: string, api: MegabrainApi) => {
      exposedApi = api;
    },
  },
  ipcRenderer: {
    invoke: (...args: unknown[]) => mockInvoke(...args),
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  webUtils: {
    getPathForFile: (file: File) => mockGetPathForFile(file),
  },
}));

describe("preload: attachDroppedFiles", () => {
  beforeEach(async () => {
    vi.resetModules();
    mockInvoke.mockReset();
    mockGetPathForFile.mockReset();
    exposedApi = undefined;
    await import("./preload.js");
  });

  it("client-runtime-efficiency: Отклонение перетаскиваемого вложения свыше 50 МБ до выделения ArrayBuffer", async () => {
    expect(exposedApi).toBeDefined();
    mockGetPathForFile.mockReturnValue("");
    mockInvoke.mockResolvedValue(["a-1"]);

    const hugeArrayBuffer = vi.fn(async () => new ArrayBuffer(16));
    const hugeFile = {
      name: "archive.bin",
      type: "application/octet-stream",
      size: 50 * 1024 * 1024 + 1,
      arrayBuffer: hugeArrayBuffer,
    } as unknown as File;

    const okArrayBuffer = vi.fn(async () => new Uint8Array([1, 2, 3, 4]).buffer);
    const okFile = {
      name: "note.txt",
      type: "text/plain",
      size: 4,
      arrayBuffer: okArrayBuffer,
    } as unknown as File;

    const ids = await exposedApi!.attachDropped([hugeFile, okFile], { spaceId: "spc_1" });

    expect(hugeArrayBuffer).not.toHaveBeenCalled();
    expect(okArrayBuffer).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith("space.attachBuffers", {
      files: [{ name: "note.txt", data: new Uint8Array([1, 2, 3, 4]) }],
      spaceId: "spc_1",
    });
    expect(ids).toEqual(["a-1"]);
  });

  it("сохраняет повторную проверку data.byteLength после arrayBuffer() и использует attachPaths для локальных файлов", async () => {
    expect(exposedApi).toBeDefined();
    mockInvoke.mockResolvedValue(["a-path"]);

    const spoofed = {
      name: "spoofed.bin",
      type: "application/octet-stream",
      size: 10,
      arrayBuffer: vi.fn(async () => new ArrayBuffer(50 * 1024 * 1024 + 1)),
    } as unknown as File;

    const local = {
      name: "report.pdf",
      type: "application/pdf",
      size: 100 * 1024 * 1024,
      arrayBuffer: vi.fn(async () => new ArrayBuffer(0)),
    } as unknown as File;

    mockGetPathForFile.mockImplementation((f: File) => (f === local ? "/tmp/report.pdf" : ""));

    const ids = await exposedApi!.attachDropped([spoofed, local]);

    expect(spoofed.arrayBuffer).toHaveBeenCalledTimes(1);
    expect(local.arrayBuffer).not.toHaveBeenCalled();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith("space.attachPaths", { paths: ["/tmp/report.pdf"] });
    expect(ids).toEqual(["a-path"]);
  });
});
