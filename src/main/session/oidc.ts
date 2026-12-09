import { createHash, randomBytes } from "node:crypto";

export const OIDC_CLIENT_ID = "megabrain-desktop";
/** Возврат по схеме приложения: у клиента нет слушающих портов (спека `gateway-connection`). */
export const OIDC_REDIRECT_URI = "megabrain://auth/callback";

export type LoginFailure = "cancelled" | "denied" | "device_revoked" | "device_conflict" | "unavailable" | "failed";

/** Отказ входа с причиной, понятной пользователю (спека «Вход отменён или отклонён»). */
export class LoginError extends Error {
  constructor(
    readonly kind: LoginFailure,
    message: string,
  ) {
    super(message);
  }
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export interface OidcLoginOptions {
  readonly cortexUrl: string;
  /** Открыть адрес в системном браузере (встроенный webview для входа не используется, design, решение 5). */
  readonly openBrowser: (url: string) => Promise<void>;
  readonly timeoutMs?: number;
  /** Язык страницы входа cortex (OIDC `ui_locales`) — текущий язык приложения. */
  readonly uiLocale?: () => string | undefined;
  /** Как часто спрашивать cortex о результате входа (`/oauth/handoff`), мс; 0 — не спрашивать. */
  readonly pollMs?: number;
  readonly fetch?: typeof fetch;
}

/**
 * Authorization Code + PKCE через системный браузер. Возврат приходит в main как ссылка `megabrain://auth/callback`
 * (`open-url` или аргументы второго экземпляра) и передаётся в `deliver`, а если браузер приложение не открыл —
 * опросом `/oauth/handoff`: что придёт первым.
 */
export class OidcLogin {
  private pending: { state: string; verifier: string; resolve: (code: string) => void; reject: (e: LoginError) => void; timer: NodeJS.Timeout; poll?: NodeJS.Timeout } | undefined;

  constructor(private readonly o: OidcLoginOptions) {}

  get inProgress(): boolean {
    return this.pending !== undefined;
  }

  async begin(): Promise<{ code: string; verifier: string }> {
    this.cancel();
    const { verifier, challenge } = pkcePair();
    const state = randomBytes(16).toString("base64url");
    const url = new URL("/oauth/authorize", this.o.cortexUrl);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: OIDC_CLIENT_ID,
      redirect_uri: OIDC_REDIRECT_URI,
      scope: "openid",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
    }).toString();
    const lang = this.o.uiLocale?.();
    if (lang) url.searchParams.set("ui_locales", lang);
    const code = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => this.finish(new LoginError("cancelled", "Вход не завершён: окно входа закрыто или время ожидания истекло")), this.o.timeoutMs ?? 300_000);
      this.pending = { state, verifier, resolve, reject, timer };
    });
    await this.o.openBrowser(url.toString());
    this.schedulePoll(state);
    return { code: await code, verifier };
  }

  /**
   * Результат входа без ссылки `megabrain://`: браузер не всегда открывает приложение по схеме (Chrome
   * молча блокирует переход). Cortex отдаёт код один раз по `state`; без PKCE-верификатора код бесполезен.
   * Слушающих портов у приложения при этом нет.
   */
  private schedulePoll(state: string): void {
    const every = this.o.pollMs ?? 1000;
    const p = this.pending;
    if (every <= 0 || !p || p.state !== state) return;
    p.poll = setTimeout(() => void this.pollOnce(state).finally(() => this.schedulePoll(state)), every);
  }

  private async pollOnce(state: string): Promise<void> {
    let body: { code?: string; state?: string; error?: string; error_description?: string };
    try {
      const res = await (this.o.fetch ?? fetch)(new URL("/oauth/handoff", this.o.cortexUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: OIDC_CLIENT_ID, state }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return; // вход не завершён или cortex без передачи — ждём ссылку возврата
      body = (await res.json()) as typeof body;
    } catch {
      return;
    }
    if (this.pending?.state !== state || body.state !== state) return;
    if (body.error) this.finish(new LoginError(body.error === "access_denied" ? "denied" : "failed", body.error_description || "Вход отклонён службой SSO"));
    else if (body.code) this.finish(body.code);
  }

  /** Ссылка возврата из браузера; false — не наша или не ожидалась. */
  deliver(callbackUrl: string): boolean {
    let u: URL;
    try {
      u = new URL(callbackUrl);
    } catch {
      return false;
    }
    if (`${u.protocol}//${u.host}${u.pathname}` !== OIDC_REDIRECT_URI || !this.pending) return false;
    if (u.searchParams.get("state") !== this.pending.state) return false; // чужой или устаревший ответ
    const error = u.searchParams.get("error");
    if (error) {
      this.finish(new LoginError(error === "access_denied" ? "denied" : "failed", u.searchParams.get("error_description") || "Вход отклонён службой SSO"));
      return true;
    }
    const code = u.searchParams.get("code");
    if (!code) return false;
    this.finish(code);
    return true;
  }

  /** Пользователь отменил вход в приложении. */
  cancel(): void {
    if (this.pending) this.finish(new LoginError("cancelled", "Вход отменён"));
  }

  private finish(r: string | LoginError): void {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    clearTimeout(p.timer);
    clearTimeout(p.poll);
    if (typeof r === "string") p.resolve(r);
    else p.reject(r);
  }
}
