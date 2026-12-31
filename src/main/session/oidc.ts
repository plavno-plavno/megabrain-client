import { createHash, randomBytes } from "node:crypto";

export const OIDC_CLIENT_ID = "megabrain-desktop";
/** Callback via the app URL scheme: the client opens no listening ports (`gateway-connection` spec). */
export const OIDC_REDIRECT_URI = "megabrain://auth/callback";

export type LoginFailure = "cancelled" | "denied" | "device_revoked" | "device_conflict" | "unavailable" | "failed";

/** Sign-in failure with a user-friendly reason ("Sign-in canceled or denied" spec). */
export class LoginError extends Error {
  constructor(
    readonly kind: LoginFailure,
    message: string,
  ) {
    super(message);
  }
}

/** Explicit cancellation returns to the initial screen. Timeouts still show a reason. */
export class UserCancelledLogin extends LoginError {
  constructor() {
    super("cancelled", "Вход отменён");
  }
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export interface OidcLoginOptions {
  readonly cortexUrl: string;
  /** Open the URL in the system browser (embedded webview is not used for sign-in, design decision 5). */
  readonly openBrowser: (url: string) => Promise<void>;
  readonly timeoutMs?: number;
  /** Cortex sign-in page language (OIDC `ui_locales`) — current application language. */
  readonly uiLocale?: () => string | undefined;
  /** How often to poll cortex for the sign-in result (`/oauth/handoff`), ms; 0 disables polling. */
  readonly pollMs?: number;
  readonly fetch?: typeof fetch;
}

/**
 * Authorization Code + PKCE via the system browser. The callback arrives in main as a `megabrain://auth/callback`
 * URL (`open-url` or second-instance arguments) and is passed to `deliver`, or if the browser fails to open the app,
 * via polling `/oauth/handoff` — whichever arrives first.
 */
export class OidcLogin {
  private pending: { state: string; url: string; controller: AbortController; resolve: (code: string) => void; reject: (e: LoginError) => void; timer: NodeJS.Timeout; poll?: NodeJS.Timeout } | undefined;

  constructor(private readonly o: OidcLoginOptions) {}

  get inProgress(): boolean {
    return this.pending !== undefined;
  }

  get pendingUrl(): string | undefined {
    return this.pending?.url;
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
      this.pending = { state, url: url.toString(), controller: new AbortController(), resolve, reject, timer };
    });
    // A stalled desktop portal must not block cancellation or a retry in a different browser.
    void this.o.openBrowser(url.toString()).catch(() => {
      if (this.pending?.state === state) this.finish(new LoginError("failed", "Не удалось открыть страницу в системном браузере."));
    });
    this.schedulePoll(state);
    return { code: await code, verifier };
  }

  /**
   * Sign-in result without a `megabrain://` URL: browsers do not always launch the app via custom scheme (Chrome
   * silently blocks the redirect). Cortex returns the code once per `state`; without the PKCE verifier the code is useless.
   * The app still opens no listening ports.
   */
  private schedulePoll(state: string): void {
    const every = this.o.pollMs ?? 1000;
    const p = this.pending;
    if (every <= 0 || !p || p.state !== state) return;
    p.poll = setTimeout(() => void this.pollOnce(state, p.controller.signal).finally(() => this.schedulePoll(state)), every);
  }

  private async pollOnce(state: string, signal: AbortSignal): Promise<void> {
    let body: { code?: string; state?: string; error?: string; error_description?: string };
    try {
      const res = await (this.o.fetch ?? fetch)(new URL("/oauth/handoff", this.o.cortexUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ client_id: OIDC_CLIENT_ID, state }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      });
      if (!res.ok) return; // sign-in incomplete or cortex handoff disabled — wait for callback URL
      body = (await res.json()) as typeof body;
    } catch {
      return;
    }
    if (this.pending?.state !== state || body.state !== state) return;
    if (body.error) this.finish(new LoginError(body.error === "access_denied" ? "denied" : "failed", body.error_description || "Вход отклонён службой SSO"));
    else if (body.code) this.finish(body.code);
  }

  /** Callback URL from browser; false — not ours or unexpected. */
  deliver(callbackUrl: string): boolean {
    let u: URL;
    try {
      u = new URL(callbackUrl);
    } catch {
      return false;
    }
    if (`${u.protocol}//${u.host}${u.pathname}` !== OIDC_REDIRECT_URI || !this.pending) return false;
    if (u.searchParams.get("state") !== this.pending.state) return false; // foreign or stale response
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

  /** User canceled sign-in in the application. */
  cancel(): void {
    if (this.pending) this.finish(new UserCancelledLogin());
  }

  private finish(r: string | LoginError): void {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    p.controller.abort();
    clearTimeout(p.timer);
    clearTimeout(p.poll);
    if (typeof r === "string") p.resolve(r);
    else p.reject(r);
  }
}
