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

      if (u.pathname === "/api/v1/me/notifications") {
        const s = bearer ? sessions.get(bearer) : undefined;
        const user = s ? users.get(s.userId) : undefined;
        if (!user) return json(res, 401, { code: "unauthorized" });
        if (req.method === "GET") return json(res, 200, { email: user.email, phone: user.phone, channel: user.channel });
        if (req.method === "PUT") {
          const b = await readBody(req);
          const phone = b.phone === null ? null : String(b.phone);
          if (phone !== null && !/^\+[1-9]\d{7,14}$/.test(phone))
            return json(res, 422, { code: "invalid_phone", message: "номер должен быть в формате E.164, например +375291234567" });
          if (b.channel === "whatsapp" && phone === null) return json(res, 422, { code: "invalid_phone", message: "для WhatsApp нужен номер телефона" });
          user.phone = phone;
          user.channel = b.channel === "whatsapp" ? "whatsapp" : "email";
          return json(res, 200, { email: user.email, phone: user.phone, channel: user.channel });
        }
      }
      json(res, 404, { code: "not_found" });
    })().catch((e: unknown) => json(res, 500, { code: "internal", message: String(e) }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));

  const mock: MockCortex = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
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
