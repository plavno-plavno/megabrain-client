import { createHash, verify } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { promises } from "node:fs";
const { open, rename, rm } = promises;
import { join } from "node:path";

export const channel = "https://meridian.plavno.app/downloads/updates/v1";
const versionPattern = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const maxSize = 128 * 1024 * 1024;
export type Release = { version: string; electron: string; size: number; sha256: string };
type Manifest = Release & { signature: string };
type State = { active?: Manifest; pending?: Manifest; trying?: Manifest; failed?: string };

export function signedBytes(r: Release) {
  return Buffer.from(JSON.stringify(["Meridian0/v1", r.version, r.electron, r.size, r.sha256]));
}

export function trusted(r: Manifest, key: string, electron: string): boolean {
  return Boolean(
    r &&
    typeof r.version === "string" &&
    versionPattern.test(r.version) &&
    r.electron === electron &&
    Number.isSafeInteger(r.size) &&
    r.size > 0 &&
    r.size <= maxSize &&
    typeof r.sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(r.sha256) &&
    typeof r.signature === "string" &&
    verify(null, signedBytes(r), key, Buffer.from(r.signature, "base64")),
  );
}

function newer(version: string, base: string) {
  if (!versionPattern.test(version) || !versionPattern.test(base)) return false;
  const parts = base.split(".");
  for (const [i, v] of version.split(".").entries()) {
    if (v !== parts[i]) return Number(v) > Number(parts[i]);
  }
  return false;
}

async function receive(url: string, limit: number, consume: (chunk: Uint8Array) => Promise<void> | void) {
  const response = await fetch(url, { redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(limit < 100000 ? 15000 : 300000) });
  const reader = response.body?.getReader();
  if (!reader || response.status !== 200) {
    await reader?.cancel();
    throw Error("Update unavailable");
  }
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return size;
      size += value.length;
      if (size > limit) throw Error("Oversized update");
      await consume(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// Called only by the installed bootstrap, after acquiring the profile lock.
export function startUpdates(profile: string, base: string, electron: string, key: string) {
  const dir = join(profile, "updates-v1", electron);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "state.json");
  const archive = (r: Manifest) => join(dir, r.version + ".asar");
  let state: State = {};
  const save = (next: State) => {
    writeFileSync(path + ".tmp", JSON.stringify(next), { mode: 0o600 });
    renameSync(path + ".tmp", path);
    state = next;
  };
  try {
    if (statSync(path).size <= 65536) state = JSON.parse(readFileSync(path, "utf8")) ?? {};
  } catch {
    /* First start or incomplete state. */
  }
  const usable = (r: Manifest | undefined, minimum: string): r is Manifest => {
    try {
      return (
        !!r &&
        trusted(r, key, electron) &&
        newer(r.version, minimum) &&
        statSync(archive(r)).size === r.size &&
        createHash("sha256")
          .update(readFileSync(archive(r)))
          .digest("hex") === r.sha256
      );
    } catch {
      return false;
    }
  };
  const active = usable(state.active, base) ? state.active : undefined;
  const failed = state.trying?.version ?? state.failed;
  const trying = usable(state.pending, active?.version ?? base) && state.pending.version !== failed ? state.pending : undefined;
  // A crash before ready() leaves the trial marked. Never retry that build automatically.
  save({ active, trying, failed });
  const current = trying ?? active;
  const version = current?.version ?? base;
  const ready = () => {
    if (trying) save({ active: trying });
    for (const file of readdirSync(dir)) {
      if (file.endsWith(".asar") && versionPattern.test(file.slice(0, -5)) && file !== version + ".asar") {
        try {
          rmSync(join(dir, file));
        } catch {
          /* Windows may still hold the previous archive. */
        }
      }
    }
  };

  async function check() {
    const chunks: Buffer[] = [];
    const url = channel + "/" + electron + "/";
    await receive(url + "latest.json", 8192, (chunk) => {
      chunks.push(Buffer.from(chunk));
    });
    const release: Manifest = JSON.parse(Buffer.concat(chunks).toString());
    if (!trusted(release, key, electron)) throw Error("Untrusted update");
    if (!newer(release.version, state.pending?.version ?? version) || (state.failed && !newer(release.version, state.failed))) return;
    const tmp = join(dir, "download.tmp");
    const hash = createHash("sha256");
    try {
      const file = await open(tmp, "w", 0o600);
      try {
        const size = await receive(url + release.version + ".asar", release.size, async (chunk) => {
          hash.update(chunk);
          await file.writeFile(chunk);
        });
        if (size !== release.size || hash.digest("hex") !== release.sha256) throw Error("Invalid update payload");
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(tmp, archive(release));
      save({ ...state, pending: release });
    } finally {
      await rm(tmp, { force: true });
    }
  }
  return { root: current && archive(current), version, ready, check };
}
