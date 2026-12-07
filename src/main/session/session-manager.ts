import { randomUUID } from "node:crypto";
import { CortexApi, CortexError, type DevicePolicy, type SessionTokens } from "./cortex-api.js";
import { LoginError, type OidcLogin } from "./oidc.js";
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
  readonly account?: Account;
  readonly deviceId?: string;
  /** Политика устройства; undefined — не получена: клиент работает как диалог без локальных инструментов. */
  readonly policy?: DevicePolicy;
  /** Причина последнего выхода или отказа входа — для экрана входа. */
  readonly reason?: { readonly kind: string; readonly message: string };
  /** Хранилище ключей недоступно: токен живёт только до закрытия приложения. */
  readonly ephemeral: boolean;
}

export interface SessionManagerOptions {
  readonly secrets: SecretStore;
  readonly cortex: CortexApi;
  readonly oidc: OidcLogin;
  readonly device: { readonly name: string; readonly platform: string };
  /** Хранилище `deviceId` по учётной записи: переживает выход (идентификатор устройства постоянен). */
  readonly deviceIds: SecretStore;
  readonly onChange?: (s: SessionSnapshot) => void;
  /** За сколько до истечения обновлять токен. */
  readonly refreshAheadMs?: number;
}

const SESSION_KEY = "session";

/**
 * Сессия пользователя в main: вход через SSO, регистрация устройства в cortex, политика устройства, обновление
 * и удаление токена (спеки `gateway-connection`, `device-policy`). Токен не покидает main.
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
      ...(this.session ? { account: this.session.account, deviceId: this.session.deviceId } : {}),
      ...(this.policy ? { policy: this.policy } : {}),
      ...(this.reason ? { reason: this.reason } : {}),
      ephemeral: !this.o.secrets.persistent,
    };
  }

  /** Повторный запуск: сохранённый токен — без нового входа; политика запрашивается обновлением токена. */
  async restore(): Promise<boolean> {
    const raw = await this.o.secrets.get(SESSION_KEY);
    if (!raw) return false;
    this.session = JSON.parse(raw) as StoredSession;
    try {
      await this.refresh();
    } catch (e) {
      if (!(e instanceof CortexError) || e.status === 0 || e.status >= 500) {
        // Cortex недоступен: сессия продолжается, пока действует токен; политики нет — без локальных инструментов.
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

  /** Вход через SSO организации, регистрация устройства, политика до первого `client.hello`. */
  async login(): Promise<void> {
    this.reason = undefined;
    this.setState("signing_in");
    try {
      const { code, verifier } = await this.o.oidc.begin();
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
      this.reason = { kind: err.kind, message: err.message };
      this.setState("signed_out");
      throw err;
    }
  }

  /** Обновление токена; изменённая политика действует со следующего локального вызова. */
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

  /** Выход пользователя: токен удаляется из хранилища ключей. */
  async logout(): Promise<void> {
    await this.clear(undefined);
  }

  /** Шлюз отклонил токен (истёк или отозван): без повторов, токен удаляется, экран входа. */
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
    // Свой deviceId на каждую пару «установка + пользователь».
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
        else this.scheduleRefresh(30_000); // cortex недоступен: последняя полученная политика продолжает действовать
      });
    }, delay);
    this.refreshTimer.unref?.();
  }

  private setState(s: SessionState): void {
    this.state = s;
    this.o.onChange?.(this.snapshot());
  }
}
