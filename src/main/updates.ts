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

async function receive(url: string, limit: number, consume: (chunk: Uint8Array) => Promise<void> | void, signal = AbortSignal.timeout(limit < 100000 ? 15000 : 300000)) {
  const response = await fetch(url, { redirect: "error", credentials: "omit", cache: "no-store", signal });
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

// A public signal can only trigger a fresh, independently verified manifest request.
export async function waitForRelease(since: string, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  const url = new URL("/api/v1/client-updates/watch", channel);
  url.searchParams.set("since", since);
  await receive(
    url.href,
    1024,
    (chunk) => {
      chunks.push(Buffer.from(chunk));
    },
    AbortSignal.any([signal, AbortSignal.timeout(55000)]),
  );
  const { revision } = JSON.parse(Buffer.concat(chunks).toString());
  if (typeof revision !== "string" || !/^[a-f0-9-]{36}$/.test(revision)) throw Error("Invalid release signal");
  return revision;
}

function updateStore(profile: string, electron: string, key: string) {
  const dir = join(profile, "updates-v1", electron);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "state.json");
  const archive = (r: Manifest) => join(dir, r.version + ".asar");

  const save = (next: State) => {
    writeFileSync(path + ".tmp", JSON.stringify(next), { mode: 0o600 });
    renameSync(path + ".tmp", path);
  };
  const read = (): State => (statSync(path).size <= 65536 ? (JSON.parse(readFileSync(path, "utf8")) ?? {}) : {});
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
  return { read, save, usable, dir, archive };
}

// Called only by the installed bootstrap, after acquiring the profile lock.
export function startUpdates(profile: string, base: string, electron: string, key: string) {
  const { read, save, usable, dir, archive } = updateStore(profile, electron, key);
  let state: State = {};
  try {
    state = read();
  } catch {
    /* First start or incomplete state. */
  }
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

  return { root: current && archive(current), version, ready, ...releaseDownloader(profile, version, electron, key) };
}

// Runs inside the updatable application too, including on installations with a 0.1.3 bootstrap.
// Never perform the boot trial or clear the rollback marker in this path.
export function releaseDownloader(profile: string, version: string, electron: string, key: string) {
  const { read, save, usable, dir, archive } = updateStore(profile, electron, key);
  const staged = (expected: string) => {
    const { pending } = read();
    return pending?.version === expected && usable(pending, version);
  };
  async function check(available?: (version: string) => void) {
    const chunks: Buffer[] = [];
    const url = channel + "/" + electron + "/";
    await receive(url + "latest.json", 8192, (chunk) => {
      chunks.push(Buffer.from(chunk));
    });
    const release: Manifest = JSON.parse(Buffer.concat(chunks).toString());
    if (!trusted(release, key, electron)) throw Error("Untrusted update");
    const state = read();
    if (state.trying || !newer(release.version, version) || (state.failed && !newer(release.version, state.failed))) return;
    if (state.pending && newer(state.pending.version, release.version)) return;
    if (staged(release.version)) return release.version;
    available?.(release.version);
    // The legacy bootstrap can independently stage the same release using download.tmp.
    const tmp = join(dir, "release.tmp");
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
      const latest = read();
      if (latest.pending && newer(latest.pending.version, release.version)) return;
      await rename(tmp, archive(release));
      save({ ...latest, pending: release });
      return release.version;
    } finally {
      await rm(tmp, { force: true });
    }
  }
  return { check, staged };
}
