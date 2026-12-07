import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Хранилище секретов main. Токен — только в хранилище ключей ОС (через `safeStorage`: Keychain, DPAPI,
 * libsecret); если его нет, секреты живут только в памяти (спека «Хранилище ключей недоступно»).
 */
export interface SecretStore {
  /** false — хранилище ключей недоступно, данные не переживут перезапуск. */
  readonly persistent: boolean;
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface Cipher {
  encrypt(plain: string): Buffer;
  decrypt(data: Buffer): string;
}

export function memorySecretStore(): SecretStore {
  const m = new Map<string, string>();
  return {
    persistent: false,
    get: async (k) => m.get(k),
    set: async (k, v) => void m.set(k, v),
    delete: async (k) => void m.delete(k),
  };
}

/** Зашифрованные ключом ОС файлы в каталоге профиля; имя файла — хэш ключа, открытого текста на диске нет. */
export function encryptedFileSecretStore(dir: string, cipher: Cipher): SecretStore {
  const file = (k: string) => join(dir, `${createHash("sha256").update(k).digest("hex").slice(0, 32)}.bin`);
  return {
    persistent: true,
    async get(k) {
      const data = await readFile(file(k)).catch(() => undefined);
      if (!data) return undefined;
      try {
        return cipher.decrypt(data);
      } catch {
        return undefined; // ключ ОС сменился — секрет недоступен, нужен новый вход
      }
    },
    async set(k, v) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(file(k), cipher.encrypt(v), { mode: 0o600 });
    },
    async delete(k) {
      await rm(file(k), { force: true });
    },
  };
}
