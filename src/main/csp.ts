/**
 * Строгая CSP renderer'а (design, решения 1 и 10): без 'unsafe-inline' и внешних источников.
 * Встроенные скрипты статического экспорта Next.js разрешены по хэшам из `renderer/out/csp.json`.
 */
export function buildCsp(scriptHashes: readonly string[]): string {
  return [
    "default-src 'none'",
    `script-src 'self' ${scriptHashes.join(" ")}`.trim(),
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    // Фоновое видео экрана входа — только из сборки приложения.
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
