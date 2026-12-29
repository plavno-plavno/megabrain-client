import { mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  asMultiCursorStore,
  DEFAULT_CURSOR_DEBOUNCE_MS,
  fileMultiCursorStore,
  memoryMultiCursorStore,
} from "./cursor-store.js";
import { PERSONAL_STREAM_KEY, spaceStreamKey } from "../../shared/spaces.js";

const dirs: string[] = [];
async function tmpFile(name = "cursors.json"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mb-cursor-"));
  dirs.push(dir);
  return join(dir, name);
}

afterEach(async () => {
  vi.useRealTimers();
  while (dirs.length) {
    const d = dirs.pop() as string;
    await rm(d, { recursive: true, force: true });
  }
});

describe("MultiCursorStore", () => {
  it("хранит и очищает курсоры раздельно по streamKey и сохраняет права файла 0600", async () => {
    const file = await tmpFile();
    const s1 = fileMultiCursorStore(file);
    const k1 = spaceStreamKey("spc_1", "thr_1");
    const k2 = spaceStreamKey("spc_1", "thr_2");

    await s1.setFor(PERSONAL_STREAM_KEY, "c-personal-1");
    await s1.setFor(k1, "c-thr-1");
    await s1.setFor(k2, "c-thr-2");
    await s1.flush();

    const st = await stat(file);
    expect(st.mode & 0o777).toBe(0o600);

    const s2 = fileMultiCursorStore(file);
    expect(await s2.get()).toBe("c-personal-1");
    expect(await s2.getFor(k1)).toBe("c-thr-1");
    expect(await s2.getFor(k2)).toBe("c-thr-2");

    await s2.clearFor(k1);
    await s2.flush();
    expect(await s2.getFor(k1)).toBeUndefined();
    expect(await s2.getFor(k2)).toBe("c-thr-2");
    expect(await s2.get()).toBe("c-personal-1");
  });

  it("мигрирует прежний одиночный строковый курсор в ключ personal", async () => {
    const file = await tmpFile("cursor");
    await writeFile(file, "legacy-cursor-42\n", { mode: 0o600 });

    const store = fileMultiCursorStore(file);
    expect(await store.get()).toBe("legacy-cursor-42");
    expect(await store.getFor(PERSONAL_STREAM_KEY)).toBe("legacy-cursor-42");
    expect(await store.keys()).toEqual([PERSONAL_STREAM_KEY]);

    await store.setFor(spaceStreamKey("spc_1", "thr_a"), "c-a");
    await store.flush();
    const reloaded = fileMultiCursorStore(file);
    expect(await reloaded.get()).toBe("legacy-cursor-42");
    expect(await reloaded.getFor(spaceStreamKey("spc_1", "thr_a"))).toBe("c-a");
  });

  it("ограничивает число хранимых ключей тредов и не вытесняет personal", async () => {
    const store = memoryMultiCursorStore(undefined, 3);
    await store.set("p-1");
    await store.setFor("space:s:thread:1", "c1");
    await store.setFor("space:s:thread:2", "c2");
    await store.setFor("space:s:thread:3", "c3");

    expect(await store.get()).toBe("p-1");
    expect(await store.getFor("space:s:thread:1")).toBeUndefined();
    expect(await store.getFor("space:s:thread:2")).toBe("c2");
    expect(await store.getFor("space:s:thread:3")).toBe("c3");
    await expect(store.flush()).resolves.toBeUndefined();
  });

  it("client-runtime-efficiency: Коалесценция частых стриминговых дельт в одну запись на диск", async () => {
    expect(DEFAULT_CURSOR_DEBOUNCE_MS).toBeGreaterThanOrEqual(500);
    expect(DEFAULT_CURSOR_DEBOUNCE_MS).toBeLessThanOrEqual(1000);

    const file = await tmpFile();
    let onRenamed: (() => void) | undefined;
    const renamed = new Promise<void>((r) => {
      onRenamed = r;
    });
    const writeSpy = vi.fn(writeFile);
    const renameSpy = vi.fn(async (oldPath: Parameters<typeof rename>[0], newPath: Parameters<typeof rename>[1]) => {
      await rename(oldPath, newPath);
      onRenamed?.();
    });
    vi.useFakeTimers();

    const store = fileMultiCursorStore(file, {
      debounceMs: DEFAULT_CURSOR_DEBOUNCE_MS,
      io: { writeFile: writeSpy as typeof writeFile, rename: renameSpy as typeof rename },
    });

    for (let i = 1; i <= 50; i += 1) {
      await store.setFor(PERSONAL_STREAM_KEY, `delta-${i}`);
      vi.advanceTimersByTime(6);
    }

    // 50 updates over 300 ms: latest cursor is immediately visible in memory, 0 writes yet.
    expect(await store.getFor(PERSONAL_STREAM_KEY)).toBe("delta-50");
    expect(writeSpy).toHaveBeenCalledTimes(0);

    // After the debounce interval completes, at most 1 write happens with the final cursor.
    await vi.advanceTimersByTimeAsync(DEFAULT_CURSOR_DEBOUNCE_MS);
    vi.useRealTimers();
    await renamed;
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(renameSpy).toHaveBeenCalledTimes(1);

    const raw = JSON.parse(await readFile(file, "utf8")) as { format: number; cursors: Record<string, string> };
    expect(raw).toEqual({ format: 1, cursors: { [PERSONAL_STREAM_KEY]: "delta-50" } });
  });

  it("client-runtime-efficiency: Немедленный сброс курсора на контрольной точке и выходе приложения", async () => {
    const file = await tmpFile();
    const writeSpy = vi.fn(writeFile);
    vi.useFakeTimers();

    const store = fileMultiCursorStore(file, {
      debounceMs: 750,
      io: { writeFile: writeSpy as typeof writeFile },
    });

    await store.setFor(PERSONAL_STREAM_KEY, "c-checkpoint");
    expect(writeSpy).toHaveBeenCalledTimes(0);

    // Immediate flush without advancing debounce timer.
    await store.flush();
    expect(writeSpy).toHaveBeenCalledTimes(1);

    // Advancing timer afterwards must not cause a duplicate write.
    await vi.advanceTimersByTimeAsync(1000);
    expect(writeSpy).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
    const reloaded = fileMultiCursorStore(file);
    expect(await reloaded.getFor(PERSONAL_STREAM_KEY)).toBe("c-checkpoint");

    // asMultiCursorStore preserves flush() forwarding.
    const wrapped = asMultiCursorStore({
      get: () => store.get(),
      set: (c) => store.set(c),
      clear: () => store.clear(),
      flush: () => store.flush(),
    });
    await wrapped.set("c-wrapped");
    await wrapped.flush();
    expect(writeSpy).toHaveBeenCalledTimes(2);
  });

  it("client-runtime-efficiency: Отсутствие гонок временных файлов при параллельных сбросах", async () => {
    const file = await tmpFile();
    const tmpPaths: string[] = [];
    let releaseFirstWrite: (() => void) | undefined;
    let writeCount = 0;

    const delayedWrite = (async (p: Parameters<typeof writeFile>[0], data: Parameters<typeof writeFile>[1], options?: Parameters<typeof writeFile>[2]) => {
      writeCount += 1;
      tmpPaths.push(String(p));
      if (writeCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstWrite = resolve;
        });
      }
      return writeFile(p, data, options);
    }) as typeof writeFile;

    const store = fileMultiCursorStore(file, {
      debounceMs: 750,
      io: { writeFile: delayedWrite },
    });

    await store.setFor(PERSONAL_STREAM_KEY, "c-first");
    const firstFlush = store.flush();

    // While first write is in flight, mutate and call flush() again back-to-back.
    await new Promise((r) => setTimeout(r, 10));
    await store.setFor(PERSONAL_STREAM_KEY, "c-second");
    const secondFlush = store.flush();

    releaseFirstWrite?.();
    await Promise.all([firstFlush, secondFlush]);

    // Each write used a distinct `${file}.${pid}.${seq}.tmp` filename.
    expect(tmpPaths.length).toBe(2);
    expect(tmpPaths[0]).not.toBe(tmpPaths[1]);
    for (const p of tmpPaths) {
      expect(p).toMatch(new RegExp(`^${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.${process.pid}\\.\\d+\\.tmp$`));
    }

    const st = await stat(file);
    expect(st.mode & 0o777).toBe(0o600);
    const parsed = JSON.parse(await readFile(file, "utf8")) as { format: number; cursors: Record<string, string> };
    expect(parsed).toEqual({ format: 1, cursors: { [PERSONAL_STREAM_KEY]: "c-second" } });
  });
});
