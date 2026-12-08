import { z } from "zod";
import { LoginError, OIDC_CLIENT_ID, OIDC_REDIRECT_URI } from "./oidc.js";

/** Политика устройства по роли (cortex `device-registry`): только сужает доступ. */
export const DevicePolicy = z.object({
  allowRoots: z.boolean(),
  allowWrite: z.boolean(),
  uploadFileTypes: z.array(z.string().max(20)).max(200),
});
export type DevicePolicy = z.infer<typeof DevicePolicy>;

const TokenResponse = z.object({ access_token: z.string().min(1), refresh_token: z.string().min(1), expires_in: z.number().positive() });
const UserTokenResponse = TokenResponse.extend({ user: z.object({ id: z.string(), tenant: z.string(), email: z.string() }) });
const RegisterResponse = z.object({ device: z.object({ deviceId: z.string(), status: z.string() }), session: TokenResponse, policy: DevicePolicy });
const RefreshResponse = TokenResponse.extend({ policy: DevicePolicy });
const MailProvider = z.enum(["google", "microsoft"]);
export const NotificationSettings = z.object({
  email: z.string().nullable(),
  phone: z.string().nullable(),
  channel: z.enum(["email", "whatsapp"]),
  whatsappAvailable: z.boolean().default(false),
  /** Подключённый для уведомлений ящик Gmail или Outlook. */
  mailbox: z
    .object({ provider: MailProvider, address: z.string(), state: z.enum(["connected", "reauth_required"]) })
    .nullable()
    .default(null),
  /** Провайдеры почты, настроенные в установке. */
  mailProviders: z.array(MailProvider).default([]),
});
export type NotificationSettings = z.infer<typeof NotificationSettings>;
/** Настройки пользователя: язык интерфейса, список языков установки и языки с письмом справа налево. */
export const UserSettings = z.object({ language: z.string(), languages: z.array(z.string()).default([]), rtl: z.array(z.string()).default([]) });

export interface SessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
}

/** Cortex отклонил запрос: `status` и код ответа. */
export class CortexError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Сколько попыток ввода кода осталось (подтверждение номера). */
    readonly attemptsLeft?: number,
  ) {
    super(message);
  }
}

/** HTTP-клиент cortex для входа, регистрации устройства, политики и профиля (адреса — docs/cortex-api.md). */
export class CortexApi {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async call<T>(path: string, init: RequestInit, schema: z.ZodType<T>): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchImpl(new URL(path, this.baseUrl), {
        ...init,
        headers: { "content-type": "application/json", ...(init.headers ?? {}) },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new CortexError(0, "unavailable", e instanceof Error ? e.message : "cortex unavailable");
    }
    const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string; message?: string; attemptsLeft?: number };
    if (!res.ok) throw new CortexError(res.status, body.code ?? body.error ?? "error", body.message ?? `cortex responded ${res.status}`, body.attemptsLeft);
    return schema.parse(body);
  }

  async exchangeCode(code: string, verifier: string) {
    const r = await this.call(
      "/oauth/token",
      { method: "POST", body: JSON.stringify({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: OIDC_REDIRECT_URI, client_id: OIDC_CLIENT_ID }) },
      UserTokenResponse,
    );
    return { userToken: r.access_token, user: r.user };
  }

  async registerDevice(userToken: string, device: { deviceId: string; name: string; platform: string }) {
    try {
      const r = await this.call("/api/v1/me/devices", { method: "POST", headers: { authorization: `Bearer ${userToken}` }, body: JSON.stringify(device) }, RegisterResponse);
      return { tokens: tokens(r.session), policy: r.policy };
    } catch (e) {
      if (e instanceof CortexError && e.code === "device_revoked") throw new LoginError("device_revoked", "Это устройство отозвано администратором. Обратитесь к администратору.");
      if (e instanceof CortexError && e.code === "device_conflict")
        throw new LoginError("device_conflict", "Установка зарегистрирована на другого пользователя. Обратитесь к администратору.");
      throw e;
    }
  }

  async refresh(refreshToken: string, deviceId: string) {
    const r = await this.call(
      "/oauth/token",
      { method: "POST", body: JSON.stringify({ grant_type: "refresh_token", refresh_token: refreshToken, device_id: deviceId, client_id: OIDC_CLIENT_ID }) },
      RefreshResponse,
    );
    return { tokens: tokens(r), policy: r.policy };
  }

  getNotifications(token: string) {
    return this.call("/api/v1/me/notifications", { method: "GET", headers: { authorization: `Bearer ${token}` } }, NotificationSettings);
  }

  /** Канал уведомлений; новый номер сохраняется только через подтверждение кодом. */
  saveNotifications(token: string, s: { channel: "email" | "whatsapp" }) {
    return this.call(
      "/api/v1/me/notifications",
      { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ channel: s.channel }) },
      NotificationSettings,
    );
  }

  /** Адрес входа в ящик у провайдера: клиент открывает его в системном браузере. */
  startMailbox(token: string, provider: "google" | "microsoft") {
    return this.call(`/api/v1/me/mailbox/${provider}/start`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" }, z.object({ url: z.string().url() }));
  }

  async disconnectMailbox(token: string) {
    await this.call("/api/v1/me/mailbox", { method: "DELETE", headers: { authorization: `Bearer ${token}` } }, z.unknown());
    return this.getNotifications(token);
  }

  startPhoneVerification(token: string, phone: string) {
    return this.call(
      "/api/v1/me/phone/verification",
      { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ phone }) },
      z.object({ verificationId: z.string(), expiresAt: z.string() }),
    );
  }

  confirmPhone(token: string, verificationId: string, code: string) {
    return this.call(
      "/api/v1/me/phone/verification/confirm",
      { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ verificationId, code }) },
      NotificationSettings,
    );
  }

  removePhone(token: string) {
    return this.call("/api/v1/me/phone", { method: "DELETE", headers: { authorization: `Bearer ${token}` } }, NotificationSettings);
  }

  /** Язык интерфейса из профиля пользователя (переводы — на клиенте, cortex хранит код). */
  getSettings(token: string) {
    return this.call("/api/v1/me/settings", { method: "GET", headers: { authorization: `Bearer ${token}` } }, UserSettings);
  }

  requestTestNotification(token: string) {
    return this.call("/api/v1/me/notifications/test", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" }, z.object({ queued: z.boolean() }));
  }
}

const tokens = (t: z.infer<typeof TokenResponse>): SessionTokens => ({ accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000 });
