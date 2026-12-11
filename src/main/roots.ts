/**
 * Opened folders (`workspace-roots` spec, tasks 6.1–6.6, 7.4): selected only via the system dialog from main,
 * stored per account, inaccessible folders are excluded, and `allowRoots` plus the file-access toggle
 * determine what is advertised in `client.hello`.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { rootOpenCheck, type DenyCategory, type DenyContext } from "../shared/fs/deny-list.js";
import type { RootView } from "../shared/ui.js";

export interface StoredRoot {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

interface StoredState {
  roots: StoredRoot[];
  filesEnabled: boolean;
}

export type PickResult =
  | { readonly kind: "added"; readonly root: RootView; readonly warnHome: boolean }
  | { readonly kind: "cancelled" }
  | { readonly kind: "denied"; readonly category: DenyCategory }
  | { readonly kind: "policy" }
  | { readonly kind: "duplicate" };

export interface RootsOptions {
  /** Profile directory for per-account lists. */
  readonly dir: string;
  readonly deny: DenyContext;
  /** System folder picker dialog; the path comes only from here, never passed by the renderer. */
  readonly pickFolder: () => Promise<string | undefined>;
  /** Confirmation for opening the entire home directory. */
  readonly confirmHome: (path: string) => Promise<boolean>;
  readonly allowRoots: () => boolean;
  readonly onChange: () => void;
}

export class RootsManager {
  private account: string | undefined;
  private state: StoredState = { roots: [], filesEnabled: true };

  constructor(private readonly o: RootsOptions) {}

  private file(account: string): string {
    return join(this.o.dir, `roots-${Buffer.from(account).toString("base64url")}.json`);
  }

  /** Account changed (sign-in, sign-out): load its list. */
  setAccount(account: { tenant: string; userId: string } | undefined): void {
    this.account = account ? `${account.tenant}:${account.userId}` : undefined;
    this.state = { roots: [], filesEnabled: true };
    if (this.account && existsSync(this.file(this.account))) {
      try {
        const s = JSON.parse(readFileSync(this.file(this.account), "utf8")) as StoredState;
        this.state = { roots: Array.isArray(s.roots) ? s.roots : [], filesEnabled: s.filesEnabled !== false };
      } catch {
        // corrupted list — start with an empty one
      }
    }
    this.o.onChange();
  }

  private save(): void {
    if (!this.account) return;
    const f = this.file(this.account);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(`${f}.tmp`, JSON.stringify(this.state), { mode: 0o600 });
    renameSync(`${f}.tmp`, f);
    this.o.onChange();
  }

  private available(r: StoredRoot): boolean {
    try {
      return statSync(r.path).isDirectory();
    } catch {
      return false;
    }
  }

  /** List for the folders screen: full paths and availability. */
  list(): RootView[] {
    return this.state.roots.map((r) => ({ ...r, available: this.available(r) }));
  }

  get filesEnabled(): boolean {
    return this.state.filesEnabled;
  }

  /** Effective folders: permitted by policy, file access enabled, folder accessible. */
  effective(): StoredRoot[] {
    if (!this.account || !this.o.allowRoots() || !this.state.filesEnabled) return [];
    return this.state.roots.filter((r) => this.available(r));
  }

  async pick(): Promise<PickResult> {
    if (!this.account) return { kind: "policy" };
    if (!this.o.allowRoots()) return { kind: "policy" };
    const path = await this.o.pickFolder();
    if (!path) return { kind: "cancelled" };
    const check = rootOpenCheck(path, this.o.deny);
    if (!check.allowed) return { kind: "denied", category: check.category };
    if (check.warnHome && !(await this.o.confirmHome(path))) return { kind: "cancelled" };
    if (this.state.roots.some((r) => r.path === path)) return { kind: "duplicate" };
    const root: StoredRoot = { id: `root-${randomUUID()}`, name: basename(path) || path, path };
    this.state.roots.push(root);
    this.save();
    return { kind: "added", root: { ...root, available: true }, warnHome: check.warnHome };
  }

  close(id: string): boolean {
    const before = this.state.roots.length;
    this.state.roots = this.state.roots.filter((r) => r.id !== id);
    if (this.state.roots.length === before) return false;
    this.save();
    return true;
  }

  setFilesEnabled(on: boolean): void {
    this.state.filesEnabled = on;
    this.save();
  }
}
