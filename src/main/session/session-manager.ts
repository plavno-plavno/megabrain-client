import { randomUUID } from "node:crypto";
import { CortexApi, CortexError, type DevicePolicy, type SessionTokens } from "./cortex-api.js";
import { LoginError, UserCancelledLogin, type OidcLogin } from "./oidc.js";
import type { SecretStore } from "./secret-store.js";

export interface Account {
  readonly userId: string;
  readonly tenant: string;
  readonly email: string;
}

interface StoredSession extends SessionTokens {
  readonly account: Account;
  readonly deviceId: string;
}

export type SessionState = "signed_out" | "signing_in" | "signed_in";

export interface SessionSnapshot {
  readonly state: SessionState;
  readonly waitingForBrowser?: boolean;
  readonly account?: Account;
  readonly deviceId?: string;
  /** Device policy; undefined if not yet received: client operates in chat-only mode without local tools. */
  readonly policy?: DevicePolicy;
  /** Reason for the last sign-out or sign-in failure — for the sign-in screen. */
  readonly reason?: { readonly kind: string; readonly message: string };
  /** Keychain unavailable: the token lives only until the app closes. */
  readonly ephemeral: boolean;
}

export interface SessionManagerOptions {
  readonly secrets: SecretStore;
  readonly cortex: CortexApi;
  readonly oidc: OidcLogin;
  readonly device: { readonly name: string; readonly platform: string };
  /** Per-account `deviceId` store: survives sign-out (device identifier is persistent). */
  readonly deviceIds: SecretStore;
  readonly onChange?: (s: SessionSnapshot) => void;
  /** How early before expiration to refresh the token. */
  readonly refreshAheadMs?: number;
}

const SESSION_KEY = "session";

/**
 * User session in main: SSO sign-in, device registration in cortex, device policy, token refresh
 * and removal (`gateway-connection`, `device-policy` specs). The token never leaves main.
 */
export class SessionManager {
  private session: StoredSession | undefined;
  private policy: DevicePolicy | undefined;
  private state: SessionState = "signed_out";
  private reason: SessionSnapshot["reason"];
  private refreshTimer: NodeJS.Timeout | undefined;

  constructor(private readonly o: SessionManagerOptions) {}

  get token(): string | undefined {
    return this.state === "signed_in" ? this.session?.accessToken : undefined;
  }

  snapshot(): SessionSnapshot {
    return {
      state: this.state,
      ...(this.state === "signing_in" && this.o.oidc.inProgress ? { waitingForBrowser: true } : {}),
      ...(this.session ? { account: this.session.account, deviceId: this.session.deviceId } : {}),
      ...(this.policy ? { policy: this.policy } : {}),
      ...(this.reason ? { reason: this.reason } : {}),
      ephemeral: !this.o.secrets.persistent,
    };
  }

  /** Subsequent launch: saved token — no re-authentication; policy is fetched via token refresh. */
  async restore(): Promise<boolean> {
    const raw = await this.o.secrets.get(SESSION_KEY);
    if (!raw) return false;
    this.session = JSON.parse(raw) as StoredSession;
    try {
      await this.refresh();
    } catch (e) {
      if (!(e instanceof CortexError) || e.status === 0 || e.status >= 500) {
        // Cortex unavailable: session continues while the token is valid; no policy — local tools disabled.
        if (this.session.expiresAt <= Date.now()) {
          await this.clear({ kind: "expired", message: "Сессия истекла, войдите снова" });
          return false;
        }
        this.setState("signed_in");
        this.scheduleRefresh(30_000);
        return true;
      }
      await this.clear({
        kind: e.code === "device_revoked" ? "device_revoked" : "expired",
        message: e.code === "device_revoked" ? "Это устройство отозвано администратором. Обратитесь к администратору." : "Сессия завершена, войдите снова",
      });
      return false;
    }
    return true;
  }

  /** Organization SSO sign-in, device registration, and policy fetch before the first `client.hello`. */
  async login(): Promise<void> {
    if (this.state === "signing_in") throw new LoginError("failed", "Ожидание входа в браузере…");
    this.reason = undefined;
    try {
      const challenge = this.o.oidc.begin();
      this.setState("signing_in");
      const { code, verifier } = await challenge;
      // The response has arrived. Hide browser actions before exchanging the code.
      this.setState("signing_in");
      const { userToken, user } = await this.o.cortex.exchangeCode(code, verifier).catch((e: unknown) => {
        throw e instanceof CortexError && e.status === 0
          ? new LoginError("unavailable", "Сервер недоступен, повторите вход позже")
          : new LoginError("failed", "Не удалось завершить вход");
      });
      const account: Account = { userId: user.id, tenant: user.tenant, email: user.email };
      const deviceId = await this.deviceIdFor(account);
      const { tokens, policy } = await this.o.cortex.registerDevice(userToken, { deviceId, ...this.o.device }).catch((e: unknown) => {
        if (e instanceof LoginError) throw e;
        throw new LoginError(e instanceof CortexError && e.status === 0 ? "unavailable" : "failed", "Не удалось зарегистрировать устройство");
      });
      this.session = { ...tokens, account, deviceId };
      this.policy = policy;
      await this.o.secrets.set(SESSION_KEY, JSON.stringify(this.session));
      this.setState("signed_in");
      this.scheduleRefresh();
    } catch (e) {
      const err = e instanceof LoginError ? e : new LoginError("failed", "Не удалось войти");
      this.session = undefined;
      this.policy = undefined;
      this.reason = err instanceof UserCancelledLogin ? undefined : { kind: err.kind, message: err.message };
      this.setState("signed_out");
      throw err;
    }
  }

  /** Token refresh; an updated policy takes effect starting with the next local call. */
  async refresh(): Promise<void> {
    const s = this.session;
    if (!s) return;
    const { tokens, policy } = await this.o.cortex.refresh(s.refreshToken, s.deviceId);
    this.session = { ...s, ...tokens };
    this.policy = policy;
    await this.o.secrets.set(SESSION_KEY, JSON.stringify(this.session));
    this.setState("signed_in");
    this.scheduleRefresh();
  }

  /** User sign-out: the token is removed from the keychain. */
  async logout(): Promise<void> {
    await this.clear(undefined);
  }

  /** Gateway rejected the token (expired or revoked): no retries, token is removed, return to sign-in screen. */
  async invalidate(reason: "expired" | "revoked" | "unauthorized"): Promise<void> {
    await this.clear({ kind: reason, message: reason === "revoked" ? "Сессия отозвана. Войдите снова или обратитесь к администратору." : "Сессия истекла, войдите снова" });
  }

  private async clear(reason: SessionSnapshot["reason"]): Promise<void> {
    clearTimeout(this.refreshTimer);
    this.session = undefined;
    this.policy = undefined;
    this.reason = reason;
    await this.o.secrets.delete(SESSION_KEY);
    this.setState("signed_out");
  }

  private async deviceIdFor(a: Account): Promise<string> {
    // Separate deviceId per "installation + user" pair.
    const key = `device:${a.tenant}:${a.userId}`;
    const existing = await this.o.deviceIds.get(key);
    if (existing) return existing;
    const id = `dev-${randomUUID()}`;
    await this.o.deviceIds.set(key, id);
    return id;
  }

  private scheduleRefresh(inMs?: number): void {
    clearTimeout(this.refreshTimer);
    const s = this.session;
    if (!s) return;
    const delay = inMs ?? Math.max(5_000, s.expiresAt - Date.now() - (this.o.refreshAheadMs ?? 60_000));
    this.refreshTimer = setTimeout(() => {
      this.refresh().catch(async (e: unknown) => {
        if (e instanceof CortexError && (e.status === 401 || e.status === 403)) await this.invalidate("revoked");
        else this.scheduleRefresh(30_000); // cortex unavailable: the last received policy remains in effect
      });
    }, delay);
    this.refreshTimer.unref?.();
  }

  private setState(s: SessionState): void {
    this.state = s;
    this.o.onChange?.(this.snapshot());
  }
}
