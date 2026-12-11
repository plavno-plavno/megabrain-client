/**
 * Hard denylist (spec `local-access-security`, design, decision 7): SSH and GPG keys, cloud and cluster
 * credentials, password stores and keychains, browser profiles, system directories. Enforced under any
 * device policy and any opened folders; cannot be narrowed by the server.
 */
import { posix, win32 } from "node:path";

export type DenyCategory = "keys" | "credentials" | "password_store" | "browser_profile" | "system";

export interface DenyContext {
  readonly platform: NodeJS.Platform;
  readonly home: string;
}

/** Directories and files forbidden by name anywhere in a path. */
const NAME_RULES: readonly { re: RegExp; category: DenyCategory }[] = [
  { re: /^\.ssh$/i, category: "keys" },
  { re: /^\.gnupg$/i, category: "keys" },
  { re: /^id_(rsa|dsa|ecdsa|ed25519|ecdsa_sk|ed25519_sk|xmss)(-cert)?(\.pub)?$/i, category: "keys" },
  { re: /\.(pem|key|p12|pfx|jks|keystore|ppk|asc|gpg)$/i, category: "keys" },
  { re: /^\.aws$/i, category: "credentials" },
  { re: /^\.kube$/i, category: "credentials" },
  { re: /^\.docker$/i, category: "credentials" },
  { re: /^\.azure$/i, category: "credentials" },
  { re: /^gcloud$/i, category: "credentials" },
  { re: /^\.env(\..+)?$/i, category: "credentials" },
  { re: /^\.(netrc|pgpass|git-credentials|npmrc|pypirc)$/i, category: "credentials" },
  { re: /^\.password-store$/i, category: "password_store" },
  { re: /\.(kdbx|kdb|agilekeychain|opvault|1pif)$/i, category: "password_store" },
  { re: /^(1password|bitwarden|keepassxc|keepass|lastpass|dashlane|enpass)$/i, category: "password_store" },
  { re: /^keyrings$/i, category: "password_store" },
  { re: /^keychains$/i, category: "password_store" },
  { re: /^\.mozilla$/i, category: "browser_profile" },
  { re: /^(google-chrome|google-chrome-beta|chromium|bravesoftware|microsoft-edge|vivaldi|opera)$/i, category: "browser_profile" },
  { re: /^(firefox|thunderbird|safari|cookies)$/i, category: "browser_profile" },
  { re: /^user data$/i, category: "browser_profile" },
];

/** Parent/directory pairs — matched only in that exact combination (e.g., `Google/Chrome`, `Microsoft/Credentials`). */
const PAIR_RULES: readonly { parent: RegExp; name: RegExp; category: DenyCategory }[] = [
  { parent: /^google$/i, name: /^(chrome|chrome beta|chrome canary)$/i, category: "browser_profile" },
  { parent: /^microsoft$/i, name: /^(edge|credentials|protect|vault|crypto|systemcertificates)$/i, category: "password_store" },
  { parent: /^mozilla$/i, name: /^(firefox|thunderbird)$/i, category: "browser_profile" },
];

const SYSTEM_POSIX = ["/etc", "/proc", "/sys", "/dev", "/boot", "/root", "/run", "/var", "/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/opt", "/snap", "/srv"];
const SYSTEM_DARWIN = ["/System", "/Library", "/usr", "/bin", "/sbin", "/etc", "/private/etc", "/private/var/db", "/private/var/root", "/dev", "/cores"];

function systemCategory(p: string, ctx: DenyContext): DenyCategory | null {
  if (ctx.platform === "win32") {
    const n = win32.normalize(p).toLowerCase();
    const drive = /^[a-z]:\\/.exec(n)?.[0] ?? "";
    const rest = n.slice(drive.length);
    if (/^(windows|program files|program files \(x86\)|programdata|system volume information|\$recycle\.bin|recovery|boot)(\\|$)/.test(rest)) return "system";
    if (n === drive) return "system"; // entire drive root
    return null;
  }
  const list = ctx.platform === "darwin" ? SYSTEM_DARWIN : SYSTEM_POSIX;
  const norm = posix.normalize(p);
  if (norm === "/") return "system";
  // Home directories under /var, /opt, etc. are rare, but the user's home directory is always eligible for consideration.
  if (ctx.home && (norm === ctx.home || norm.startsWith(`${ctx.home}/`))) return null;
  const cmp = ctx.platform === "darwin" ? (a: string) => a.toLowerCase() : (a: string) => a;
  for (const d of list) if (cmp(norm) === cmp(d) || cmp(norm).startsWith(`${cmp(d)}/`)) return "system";
  return null;
}

/** Path components for name-based checking. */
function components(p: string, ctx: DenyContext): string[] {
  return (ctx.platform === "win32" ? win32.normalize(p).split(/[\\/]+/) : posix.normalize(p).split("/")).filter(Boolean);
}

/** Denylist category for a canonical absolute path, or null. */
export function denyCategory(absPath: string, ctx: DenyContext): DenyCategory | null {
  const sys = systemCategory(absPath, ctx);
  if (sys) return sys;
  const parts = components(absPath, ctx);
  for (let i = 0; i < parts.length; i += 1) {
    const name = parts[i] as string;
    for (const r of NAME_RULES) if (r.re.test(name)) return r.category;
    if (i > 0) for (const r of PAIR_RULES) if (r.parent.test(parts[i - 1] as string) && r.name.test(name)) return r.category;
  }
  return null;
}

/** Single-name check during directory traversal (`fs.list`, `fs.search`): forbidden entries are excluded from results. */
export function deniedEntry(parentAbs: string, name: string, ctx: DenyContext): boolean {
  const sep = ctx.platform === "win32" ? "\\" : "/";
  return denyCategory(`${parentAbs.replace(/[\\/]+$/, "")}${sep}${name}`, ctx) !== null;
}

/** Cannot open an entire denylisted folder; opening the entire home directory requires a warning (task 6.5). */
export function rootOpenCheck(
  absPath: string,
  ctx: DenyContext,
): { readonly allowed: false; readonly category: DenyCategory } | { readonly allowed: true; readonly warnHome: boolean } {
  const c = denyCategory(absPath, ctx);
  if (c) return { allowed: false, category: c };
  const same = ctx.platform === "win32" || ctx.platform === "darwin" ? absPath.toLowerCase() === ctx.home.toLowerCase() : absPath === ctx.home;
  return { allowed: true, warnHome: same };
}
