import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { deferredSecretStore, encryptedFileSecretStore, type Cipher } from "./secret-store.js";

describe("SecretStore", () => {
  it("deferredSecretStore переключает persistent после attach и поддерживает async Cipher", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mb-secret-"));
    const asyncCipher: Cipher = {
      encrypt: async (plain) => Buffer.from(plain, "utf8").reverse(),
      decrypt: async (data) => Buffer.from(data).reverse().toString("utf8"),
    };
    const store = deferredSecretStore();
    expect(store.persistent).toBe(false);

    store.attach(encryptedFileSecretStore(dir, asyncCipher));
    expect(store.persistent).toBe(true);

    await store.set("session", "secret-token");
    expect(await store.get("session")).toBe("secret-token");

    await store.delete("session");
    expect(await store.get("session")).toBeUndefined();
  });
});
