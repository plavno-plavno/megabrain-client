/**
 * Mock-cortex для клиента (docs/cortex-api.md): тестовый OIDC-провайдер с PKCE (успех, отказ), регистрация
 * устройства (новое, повторное, отозванное, чужое), выдача и смена политики, обновление токена, профиль
 * с каналами уведомлений, недоступность по команде.
 */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface DevicePolicy {
  allowRoots: boolean;
  allowWrite: boolean;
  uploadFileTypes: string[];
}

export interface MockUser {
  id: string;
  tenant: string;
  email: string;
  policy: DevicePolicy;
  phone: string | null;
  channel: "email" | "whatsapp";
  mailbox?: { provider: "google" | "microsoft"; address: string; state: "connected" | "reauth_required" } | null;
}

interface Device {
  deviceId: string;
  userId: string;
  name: string;
  platform: string;
  status: "active" | "revoked";
  registrations: number;
}

export interface MockCortex {
  readonly url: string;
  readonly users: Map<string, MockUser>;
  readonly devices: Map<string, Device>;
  /** Кто войдёт при следующем /oauth/authorize; `deny` — SSO вернёт отказ. */
  nextLogin: { userId: string } | { deny: string };
  /** Cortex недоступен (503 на все запросы). */
  down: boolean;
  /** Выданные сессионные токены устройств: токен → пользователь и устройство. */
  readonly sessions: Map<string, { userId: string; deviceId: string }>;
  /** Вызывается при выдаче сессионного токена устройства (тест передаёт его mock-шлюзу). */
  onSession?: (token: string, s: { userId: string; deviceId: string }) => void;
  revokeDevice(deviceId: string): void;
  requests: { method: string; path: string }[];
  /** Мастер уведомлений: последний код подтверждения номера (в cortex его отправляет core в WhatsApp). */
  lastCode: string | null;
  /** Провайдеры почты, настроенные в установке. */
  mailProviders: ("google" | "microsoft")[];
  /** Сколько раз пользователь просил пробное уведомление. */
  testNotifications: number;
  close(): Promise<void>;
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
};
const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
  let s = "";
  for await (const c of req) s += c;
  return s ? (JSON.parse(s) as Record<string, unknown>) : {};
};

export async function startMockCortex(): Promise<MockCortex> {
  const users = new Map<string, MockUser>([
    [
      "user:42",
      {
        id: "user:42",
        tenant: "acme",
        email: "user42@example.com",
        policy: { allowRoots: true, allowWrite: false, uploadFileTypes: ["pdf", "docx", "xlsx", "txt"] },
        phone: null,
        channel: "email",
      },
    ],
    ["user:7", { id: "user:7", tenant: "acme", email: "user7@example.com", policy: { allowRoots: false, allowWrite: false, uploadFileTypes: [] }, phone: null, channel: "email" }],
  ]);
  const devices = new Map<string, Device>();
  let verification: { id: string; phone: string; code: string; attempts: number } | null = null;
  const codes = new Map<string, { userId: string; challenge: string; redirectUri: string }>();
  const userTokens = new Map<string, string>(); // токен пользователя (без устройства) → userId
  const refresh = new Map<string, { userId: string; deviceId: string }>();
  const sessions = new Map<string, { userId: string; deviceId: string }>();

  const issueSession = (userId: string, deviceId: string) => {
    const access = `sess-${randomUUID()}`;
    const r = `ref-${randomUUID()}`;
    sessions.set(access, { userId, deviceId });
    refresh.set(r, { userId, deviceId });
    mock.onSession?.(access, { userId, deviceId });
    return { access_token: access, refresh_token: r, expires_in: 3600 };
  };

  const server: Server = createServer((req, res) => {
    void (async () => {
      const u = new URL(req.url ?? "/", "http://x");
      mock.requests.push({ method: req.method ?? "GET", path: u.pathname });
      if (mock.down) return json(res, 503, { code: "unavailable" });
      const bearer = req.headers.authorization?.startsWith("Bearer ") ? req.headers.authorization.slice(7) : undefined;

      if (req.method === "GET" && u.pathname === "/oauth/authorize") {
        const redirect = u.searchParams.get("redirect_uri") ?? "";
        const state = u.searchParams.get("state") ?? "";
        if (u.searchParams.get("code_challenge_method") !== "S256" || !u.searchParams.get("code_challenge")) return json(res, 400, { code: "pkce_required" });
        const next = mock.nextLogin;
        const target = new URL(redirect);
        if ("deny" in next) {
          target.searchParams.set("error", "access_denied");
          target.searchParams.set("error_description", next.deny);
        } else {
          const code = randomUUID();
          codes.set(code, { userId: next.userId, challenge: u.searchParams.get("code_challenge") as string, redirectUri: redirect });
          target.searchParams.set("code", code);
        }
        target.searchParams.set("state", state);
        res.writeHead(302, { location: target.toString() }).end();
        return;
      }

      if (req.method === "POST" && u.pathname === "/oauth/token") {
        const b = await readBody(req);
        if (b.grant_type === "authorization_code") {
          const c = codes.get(String(b.code));
          codes.delete(String(b.code));
          const verifierHash = createHash("sha256").update(String(b.code_verifier)).digest("base64url");
          if (!c || c.challenge !== verifierHash || c.redirectUri !== b.redirect_uri) return json(res, 400, { error: "invalid_grant" });
          const user = users.get(c.userId) as MockUser;
          const t = `user-${randomUUID()}`;
          userTokens.set(t, user.id);
          return json(res, 200, { access_token: t, refresh_token: `uref-${randomUUID()}`, expires_in: 600, user: { id: user.id, tenant: user.tenant, email: user.email } });
        }
        if (b.grant_type === "refresh_token") {
          const r = refresh.get(String(b.refresh_token));
          if (!r) return json(res, 401, { code: "invalid_grant" });
          if (r.deviceId !== b.device_id) return json(res, 400, { code: "device_mismatch" });
          if (devices.get(r.deviceId)?.status === "revoked") return json(res, 403, { code: "device_revoked" });
          refresh.delete(String(b.refresh_token));
          return json(res, 200, { ...issueSession(r.userId, r.deviceId), policy: users.get(r.userId)?.policy });
        }
        return json(res, 400, { error: "unsupported_grant_type" });
      }

      if (u.pathname === "/api/v1/me/devices" && req.method === "POST") {
        const userId = bearer ? userTokens.get(bearer) : undefined;
        if (!userId) return json(res, 401, { code: "unauthorized" });
        const b = await readBody(req);
        if (!b.deviceId || !b.name || !b.platform) return json(res, 400, { code: "invalid_request" });
        const existing = devices.get(String(b.deviceId));
        if (existing && existing.userId !== userId) return json(res, 409, { code: "device_conflict" });
        if (existing?.status === "revoked") return json(res, 403, { code: "device_revoked", message: "device revoked by administrator" });
        const d = existing ?? { deviceId: String(b.deviceId), userId, name: String(b.name), platform: String(b.platform), status: "active" as const, registrations: 0 };
        d.registrations += 1;
        devices.set(d.deviceId, d);
        return json(res, 200, { device: { deviceId: d.deviceId, status: d.status }, session: issueSession(userId, d.deviceId), policy: users.get(userId)?.policy });
      }

      // Вход в ящик у «провайдера»: браузер приходит сюда по адресу из /mailbox/{provider}/start.
      if (u.pathname === "/mock-mail/authorize") {
        const user = users.get(u.searchParams.get("user") ?? "");
        const provider = u.searchParams.get("provider") === "microsoft" ? "microsoft" : "google";
        if (!user) return json(res, 400, { code: "unknown_request" });
        user.mailbox = { provider, address: provider === "google" ? "ivan@gmail.com" : "ivan@outlook.com", state: "connected" };
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<p>Готово</p>");
        return;
      }
      if (u.pathname.startsWith("/api/v1/me/")) {
        const s = bearer ? sessions.get(bearer) : undefined;
        const user = s ? users.get(s.userId) : undefined;
        if (!user) return json(res, 401, { code: "unauthorized" });
        const view = () => ({
          email: user.email,
          phone: user.phone,
          channel: user.channel,
          whatsappAvailable: user.phone !== null,
          mailbox: user.mailbox ?? null,
          mailProviders: mock.mailProviders,
        });
        const path = u.pathname.slice("/api/v1/me".length);
        if (path === "/notifications" && req.method === "GET") return json(res, 200, view());
        // Язык интерфейса (переводы — на клиенте): тестовые пользователи — на русском.
        if (path === "/settings" && req.method === "GET")
          return json(res, 200, { language: "ru", languages: ["ru", "en", "de", "es", "sv", "fi", "pl", "ar", "ur"], rtl: ["ar", "ur"] });
        if (path === "/notifications" && req.method === "PUT") {
          const b = await readBody(req);
          if (b.phone !== undefined && b.phone !== user.phone)
            return json(res, 422, { code: "phone_requires_verification", message: "a new phone number must be confirmed with a code" });
          user.channel = b.channel === "whatsapp" && user.phone ? "whatsapp" : "email";
          return json(res, 200, view());
        }
        const start = /^\/mailbox\/(google|microsoft)\/start$/.exec(path);
        if (start && req.method === "POST") {
          if (!mock.mailProviders.includes(start[1] as "google")) return json(res, 422, { code: "provider_unavailable", message: "mail provider is not configured" });
          return json(res, 200, { url: `${mock.url}/mock-mail/authorize?provider=${start[1]}&user=${encodeURIComponent(user.id)}` });
        }
        if (path === "/mailbox" && req.method === "DELETE") {
          user.mailbox = null;
          res.writeHead(204).end();
          return;
        }
        if (path === "/phone/verification" && req.method === "POST") {
          const b = await readBody(req);
          const phone = String(b.phone ?? "").replace(/[\s()-]/g, "");
          if (!/^\+[1-9]\d{6,14}$/.test(phone)) return json(res, 422, { code: "invalid_phone", message: "phone must be in E.164 format" });
          mock.lastCode = String(Math.floor(100000 + Math.random() * 900000));
          verification = { id: randomUUID(), phone, code: mock.lastCode, attempts: 0 };
          return json(res, 201, { verificationId: verification.id, expiresAt: new Date(Date.now() + 600_000).toISOString() });
        }
        if (path === "/phone/verification/confirm" && req.method === "POST") {
          const b = await readBody(req);
          if (!verification || b.verificationId !== verification.id) return json(res, 422, { code: "not_found", message: "verification expired" });
          if (b.code !== verification.code) {
            verification.attempts += 1;
            if (verification.attempts >= 5) {
              verification = null;
              return json(res, 422, { code: "too_many_attempts", message: "too many wrong codes", attemptsLeft: 0 });
            }
            return json(res, 422, { code: "wrong_code", message: "wrong code", attemptsLeft: 5 - verification.attempts });
          }
          user.phone = verification.phone;
          verification = null;
          return json(res, 200, view());
        }
        if (path === "/phone" && req.method === "DELETE") {
          user.phone = null;
          user.channel = "email";
          return json(res, 200, view());
        }
        if (path === "/notifications/test" && req.method === "POST") {
          mock.testNotifications += 1;
          return json(res, 202, { queued: true });
        }
      }
      json(res, 404, { code: "not_found" });
    })().catch((e: unknown) => json(res, 500, { code: "internal", message: String(e) }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));

  const mock: MockCortex = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    lastCode: null,
    mailProviders: ["google"],
    testNotifications: 0,
    users,
    devices,
    nextLogin: { userId: "user:42" },
    down: false,
    sessions,
    requests: [],
    revokeDevice(deviceId) {
      const d = devices.get(deviceId);
      if (d) d.status = "revoked";
      for (const [t, s] of sessions) if (s.deviceId === deviceId) sessions.delete(t);
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
  return mock;
}
