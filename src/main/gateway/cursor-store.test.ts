import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fileMultiCursorStore, memoryMultiCursorStore } from "./cursor-store.js";
import { PERSONAL_STREAM_KEY, spaceStreamKey } from "../../shared/spaces.js";

const dirs: string[] = [];
async function tmpFile(name = "cursors.json"): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mb-cursor-"));
  dirs.push(dir);
  return join(dir, name);
}

afterEach(async () => {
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

    const st = await stat(file);
    expect(st.mode & 0o777).toBe(0o600);

    const s2 = fileMultiCursorStore(file);
    expect(await s2.get()).toBe("c-personal-1");
    expect(await s2.getFor(k1)).toBe("c-thr-1");
    expect(await s2.getFor(k2)).toBe("c-thr-2");

    await s2.clearFor(k1);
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
  });
});
