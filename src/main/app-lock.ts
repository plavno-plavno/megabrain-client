import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LockView } from "../shared/ui.js";

type RecordV1 = { minutes: number; salt: string; hash: string; failures: number; retryAt: number };

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, Buffer.from(salt, "hex"), 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 }, (error, key) => (error ? reject(error) : resolve(key))),
  );
}

export class AppLock {
  private path?: string;
  private record?: RecordV1;
  private blocked = false;
  private busy = false;
  private deadline = 0;
  private generation = 0;

  constructor(
    private dir: string,
    private notify: (state: LockView) => void,
  ) {}

  get locked() {
    return this.blocked;
  }
  view(): LockView {
    return { signedIn: !!this.path, locked: this.blocked, configured: !!this.record, minutes: this.record?.minutes ?? 5, retryAt: this.record?.retryAt ?? 0 };
  }

  account(account: { tenant: string; userId: string } | undefined, restored: boolean) {
    const name =
      account &&
      createHash("sha256")
        .update(JSON.stringify([account.tenant, account.userId]))
        .digest("hex");
    const file = name && join(this.dir, "lock-" + name + ".json");
    if (file === this.path) return; // A token refresh must not unlock or reset the timer.
    this.generation++;
    this.path = file;
    this.record = undefined;
    this.blocked = false;
    if (file) {
      try {
        const rec: RecordV1 = JSON.parse(readFileSync(file, "utf8"));
        if (![1, 5, 15, 30].includes(rec.minutes) || !/^[a-f0-9]{64}$/.test(rec.hash) || !/^[a-f0-9]{32}$/.test(rec.salt)) throw Error();
        this.record = rec;
        this.blocked = restored;
      } catch (e) {
        // An unreadable verifier requires a fresh organization sign-in.
        this.blocked = restored && (e as NodeJS.ErrnoException).code !== "ENOENT";
      }
    }
    this.resetDeadline();
    this.notify(this.view());
  }

  private resetDeadline() {
    this.deadline = this.record ? Date.now() + this.record.minutes * 60000 : 0;
  }

  check() {
    if (this.deadline && Date.now() >= this.deadline) this.lock();
  }

  activity() {
    this.check();
    if (!this.blocked) this.resetDeadline();
  }

  lock() {
    if (this.blocked || !this.record) return;
    this.generation++;
    this.blocked = true;
    this.notify(this.view());
  }

  private save(rec: RecordV1) {
    const tmp = this.path + "." + randomBytes(8).toString("hex");
    writeFileSync(tmp, JSON.stringify(rec), { mode: 0o600, flag: "wx" });
    renameSync(tmp, this.path!);
    this.record = rec;
  }

  async verify(password: string, setup?: { minutes: number; next: string }) {
    if (!this.path || this.busy || (setup ? this.locked : !this.locked) || (!this.record && !setup)) return false;
    const version = this.generation;
    this.busy = true;
    try {
      const rec = this.record;
      if (rec) {
        if (Date.now() < rec.retryAt) return false;
        const actual = await derive(password, rec.salt);
        if (version !== this.generation) return false;
        if (!timingSafeEqual(actual, Buffer.from(rec.hash, "hex"))) {
          const failures = rec.failures + 1;
          const retryAt = failures < 5 ? 0 : Date.now() + Math.min(300, 30 * 2 ** (failures - 5)) * 1000;
          this.save({ ...rec, failures, retryAt });
          this.notify(this.view());
          return false;
        }
      }
      if (setup && setup.minutes === 0) {
        rmSync(this.path, { force: true });
        this.record = undefined;
      } else if (setup && setup.next) {
        if (setup.next.length < 8 || !setup.next.trim()) return false;
        const salt = randomBytes(16).toString("hex");
        const key = await derive(setup.next, salt);
        if (version !== this.generation) return false;
        this.save({ minutes: setup.minutes, salt, hash: key.toString("hex"), failures: 0, retryAt: 0 });
      } else if (rec) {
        this.save({ ...rec, minutes: setup?.minutes ?? rec.minutes, failures: 0, retryAt: 0 });
      } else return false;
      this.blocked = false;
      this.resetDeadline();
      this.notify(this.view());
      return true;
    } finally {
      this.busy = false;
    }
  }
}
