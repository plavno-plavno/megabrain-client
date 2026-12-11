/**
 * Strict renderer CSP (design, decisions 1 and 10): no 'unsafe-inline' or external origins.
 * Inline scripts from the Next.js static export are allowed via hashes in `renderer/out/csp.json`.
 */
export function buildCsp(scriptHashes: readonly string[]): string {
  return [
    "default-src 'none'",
    `script-src 'self' ${scriptHashes.join(" ")}`.trim(),
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    // Login screen background video — served only from the app bundle.
    "media-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
  ].join("; ");
}
