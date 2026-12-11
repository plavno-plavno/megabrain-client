/** Exponential backoff with jitter, capped at 30 s (design, decision 4). */
export function backoffDelay(attempt: number, opts: { baseMs?: number; maxMs?: number; random?: () => number } = {}): number {
  const base = opts.baseMs ?? 500;
  const max = opts.maxMs ?? 30_000;
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt));
  // Jitter 50–100% of exponential delay: prevents clients from reconnecting simultaneously after a shared outage.
  return Math.round(exp * (0.5 + 0.5 * (opts.random ?? Math.random)()));
}
