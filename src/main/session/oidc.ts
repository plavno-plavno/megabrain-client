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
}

/**
 * Authorization Code + PKCE через системный браузер. Возврат приходит в main как ссылка `megabrain://auth/callback`
 * (`open-url` или аргументы второго экземпляра) и передаётся в `deliver`.
 */
export class OidcLogin {
  private pending: { state: string; verifier: string; resolve: (code: string) => void; reject: (e: LoginError) => void; timer: NodeJS.Timeout } | undefined;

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
    return { code: await code, verifier };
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
    if (typeof r === "string") p.resolve(r);
    else p.reject(r);
  }
}
