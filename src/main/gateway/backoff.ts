/** Нарастающая задержка с разбросом, потолок 30 с (design, решение 4). */
export function backoffDelay(attempt: number, opts: { baseMs?: number; maxMs?: number; random?: () => number } = {}): number {
  const base = opts.baseMs ?? 500;
  const max = opts.maxMs ?? 30_000;
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt));
  // Разброс 50–100 % от экспоненты: клиенты после общего сбоя не переподключаются одновременно.
  return Math.round(exp * (0.5 + 0.5 * (opts.random ?? Math.random)()));
}
