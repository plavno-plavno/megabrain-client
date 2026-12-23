import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { buildCsp } from "./csp.js";

/** Scheme used by main to serve the static renderer export — not `file://` and not a local HTTP port (design, decision 10). */
export const APP_SCHEME = "app";
export const APP_HOST = "ui";
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
};

export interface StaticSite {
  /** Response for `app://ui/...` requests; null if the file does not exist. */
  serve(url: string): Promise<{ status: number; headers: Record<string, string>; body: Buffer | string }>;
}

/** Serves files only from the build directory; path traversal and foreign hosts return 404. */
export async function staticSite(root: string): Promise<StaticSite> {
  const hashes = JSON.parse(await readFile(join(root, "csp.json"), "utf8").catch(() => "{}")) as Record<string, string[]>;
  const all = [...new Set(Object.values(hashes).flat())];
  const base = normalize(root + sep);
  const notFound = { status: 404, headers: { "content-type": "text/plain" }, body: "not found" };

  const candidates = (pathname: string): string[] => {
    const p = decodeURIComponent(pathname).replace(/^\/+/, "");
    if (p === "") return ["index.html"];
    if (extname(p)) return [p];
    return [`${p}.html`, `${p}/index.html`];
  };

  return {
    async serve(url) {
      const u = new URL(url);
      if (u.protocol !== `${APP_SCHEME}:` || u.host !== APP_HOST) return notFound;
      for (const rel of candidates(u.pathname)) {
        const file = normalize(join(root, rel));
        if (!file.startsWith(base)) return notFound;
        const body = await readFile(file).catch(() => null);
        if (!body) continue;
        const headers: Record<string, string> = {
          "content-type": TYPES[extname(file)] ?? "application/octet-stream",
          "x-content-type-options": "nosniff",
          "cache-control": "no-store",
        };
        if (file.endsWith(".html")) {
          const key = file.slice(base.length).split(sep).join("/");
          headers["content-security-policy"] = buildCsp(hashes[key] ?? all);
        }
        return { status: 200, headers, body };
      }
      return notFound;
    },
  };
}
