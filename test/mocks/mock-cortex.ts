/**
 * Mock cortex for client (docs/cortex-api.md): test OIDC provider with PKCE (success, deny), device
 * registration (new, repeated, revoked, foreign), policy issuance and rotation, token refresh, profile
 * with notification channels, and on-demand unavailability.
 */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { UserQuotaSnapshot } from "../../src/shared/quotas.js";

export interface DevicePolicy {
  allowRoots: boolean;
  allowWrite: boolean;
  uploadFileTypes: string[];
  canCreateSpace?: boolean;
}

export interface MockSpaceMember {
  departmentId?: number | null;
  departmentPath?: string | null;
  departmentName?: string | null;
  userId: string;
  email?: string;
  name?: string;
  displayName?: string;
  role: "owner" | "editor" | "viewer";
}

export interface MockSpace {
  id: string;
  slug: string;
  title: string;
  description?: string;
  status: "active" | "archived";
  quotaBytes?: number;
  members: MockSpaceMember[];
  agents: Array<{ agentId: string; title?: string; status?: "active" | "stopped"; currentVersion?: number | null }>;
  connections: Array<{ connectionId: string; title?: string; kind?: string; status?: "open" | "closed"; requiresApproval?: boolean; allowedTools?: string[] | null }>;
}

export interface MockDirectoryDept {
  id: number;
  name: string;
  parentId: number | null;
  userCount: number;
}

export interface MockUser {
  language?: string;
  avatarUrl?: string | null;
  id: string;
  tenant: string;
  email: string;
  name?: string;
  departmentId?: number | null;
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
  readonly spaces: Map<string, MockSpace>;
  /** Optional per-user quota snapshots served by `GET /api/v1/me/quotas` (missing entry returns 404). */
  readonly quotas: Map<string, UserQuotaSnapshot>;
  departments: MockDirectoryDept[];
  direct?: (userId: string, command: Record<string, unknown>) => unknown;
  /** Who signs in on the next /oauth/authorize; `deny` makes SSO return a denial. */
  nextLogin: { userId: string } | { deny: string };
  /** Cortex is unavailable (503 for all requests). */
  down: boolean;
  /** Issued device session tokens: token → user and device. */
  readonly sessions: Map<string, { userId: string; deviceId: string }>;
  /** Called when a device session token is issued (the test passes it to the mock gateway). */
  onSession?: (token: string, s: { userId: string; deviceId: string }) => void;
  revokeDevice(deviceId: string): void;
  requests: { method: string; path: string }[];
  /** Notification wizard: latest phone verification code (in cortex, core sends it to WhatsApp). */
  lastCode: string | null;
  /** Mail providers configured in the installation. */
  mailProviders: ("google" | "microsoft")[];
  /** Number of times the user requested a test notification. */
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
  const spaces = new Map<string, MockSpace>();
  const quotas = new Map<string, UserQuotaSnapshot>();
  const sameUser = (a: string, b: string) => a === b || a.replace(/^user:/, "") === b.replace(/^user:/, "");
  const toSpaceView = (sp: MockSpace, role: MockSpaceMember["role"]) => ({
    id: sp.id,
    slug: sp.slug,
    title: sp.title,
    ...(sp.description !== undefined ? { description: sp.description } : {}),
    status: sp.status,
    ...(sp.quotaBytes !== undefined ? { quotaBytes: sp.quotaBytes } : {}),
    role,
    members: sp.members,
    agents: sp.agents,
    connections: sp.connections,
  });
  let verification: { id: string; phone: string; code: string; attempts: number } | null = null;
  const codes = new Map<string, { userId: string; challenge: string; redirectUri: string }>();
  const userTokens = new Map<string, string>(); // user token (without device) → userId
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

      // Mailbox login at the "provider": the browser arrives here via the URL from /mailbox/{provider}/start.
      if (u.pathname === "/mock-mail/authorize") {
        const user = users.get(u.searchParams.get("user") ?? "");
        const provider = u.searchParams.get("provider") === "microsoft" ? "microsoft" : "google";
        if (!user) return json(res, 400, { code: "unknown_request" });
        user.mailbox = { provider, address: provider === "google" ? "ivan@gmail.com" : "ivan@outlook.com", state: "connected" };
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<p>Готово</p>");
        return;
      }
      if (u.pathname === "/api/v1/direct" && req.method === "POST") {
        const session = bearer ? sessions.get(bearer) : undefined;
        if (!session) return json(res, 401, { code: "unauthorized" });
        const result = mock.direct?.(session.userId, await readBody(req)) ?? { org: 1, peers: [] };
        return json(res, 200, result);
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
        if (path === "/settings/avatar" && req.method === "PUT") {
          const { avatar } = await readBody(req);
          // Cortex decodes the uploaded crop and returns a much smaller WebP.
          user.avatarUrl = typeof avatar === "string" && avatar.startsWith("data:image/webp;base64,")
            ? "data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA"
            : null;
          return json(res, 200, { avatarUrl: user.avatarUrl, customAvatar: Boolean(user.avatarUrl) });
        }
        if (path === "/settings" && req.method === "PUT") user.language = String((await readBody(req)).language);
        if (path === "/settings" && (req.method === "GET" || req.method === "PUT"))
          return json(res, 200, { language: user.language ?? "ru", avatarUrl: user.avatarUrl ?? null, customAvatar: Boolean(user.avatarUrl), languages: ["ru", "en", "de", "es", "sv", "fi", "pl", "ar", "ur"], rtl: ["ar", "ur"] });
        if (path === "/quotas" && req.method === "GET") {
          const snap = quotas.get(user.id);
          if (!snap) return json(res, 404, { code: "not_found", message: "quotas not enabled" });
          return json(res, 200, snap);
        }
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
      if (u.pathname === "/api/v1/spaces" || u.pathname.startsWith("/api/v1/spaces/")) {
        const s = bearer ? sessions.get(bearer) : undefined;
        const user = s ? users.get(s.userId) : undefined;
        if (!user) return json(res, 401, { code: "unauthorized" });
        const sub = u.pathname.slice("/api/v1/spaces".length);
        if (sub === "" && req.method === "GET") {
          const list = [...spaces.values()]
            .map((sp) => {
              const member = sp.members.find((m) => sameUser(m.userId, user.id));
              return member ? toSpaceView(sp, member.role) : null;
            })
            .filter((x): x is ReturnType<typeof toSpaceView> => x !== null);
          return json(res, 200, { spaces: list });
        }
        if (sub === "" && req.method === "POST") {
          if (user.policy.canCreateSpace === false) {
            return json(res, 403, { code: "forbidden", message: "space creation is disabled" });
          }
          const b = await readBody(req);
          const title = String(b.title ?? "").trim();
          if (!title) return json(res, 422, { code: "invalid_args", message: "title is required" });
          const id = `spc_${randomUUID().slice(0, 8)}`;
          const slug =
            typeof b.slug === "string" && b.slug.trim()
              ? b.slug.trim()
              : title
                  .toLowerCase()
                  .replace(/[^a-z0-9-]+/g, "-")
                  .replace(/^-|-$/g, "") || id;
          const sp: MockSpace = {
            id,
            slug,
            title,
            ...(typeof b.description === "string" ? { description: b.description } : {}),
            status: "active",
            members: [{ userId: user.id, email: user.email, role: "owner" }],
            agents: [],
            connections: [],
          };
          spaces.set(id, sp);
          return json(res, 201, toSpaceView(sp, "owner"));
        }
        if (sub === "/directory" && req.method === "GET") {
          const q = (u.searchParams.get("q") ?? "").trim().toLowerCase();
          const depRaw = u.searchParams.get("departmentId");
          const depId = depRaw ? Number(depRaw) : undefined;
          const deptById = new Map(mock.departments.map((d) => [d.id, d]));
          const inDept = (uidDept: number | null | undefined, targetDept: number): boolean => {
            let cur = uidDept ?? null;
            while (cur !== null) {
              if (cur === targetDept) return true;
              cur = deptById.get(cur)?.parentId ?? null;
            }
            return false;
          };
          const dirUsers = [...users.values()]
            .map((usr) => {
              const numMatch = /^(?:user:)?(\d+)$/.exec(usr.id);
              const numericId = numMatch?.[1] ? Number(numMatch[1]) : 1;
              const d = usr.departmentId ? deptById.get(usr.departmentId) : undefined;
              return {
                userId: usr.id,
                numericId,
                name: usr.name ?? usr.email,
                email: usr.email,
                departmentId: usr.departmentId ?? null,
                departmentName: d?.name ?? null,
              };
            })
            .filter((usr) => depId === undefined || inDept(usr.departmentId, depId))
            .filter(
              (usr) =>
                !q ||
                usr.name.toLowerCase().includes(q) ||
                usr.email.toLowerCase().includes(q) ||
                (usr.departmentName?.toLowerCase().includes(q) ?? false),
            );
          return json(res, 200, { departments: mock.departments, users: dirUsers });
        }
        const getMatch = /^\/([^/]+)$/.exec(sub);
        if (getMatch?.[1] && req.method === "GET") {
          const sp = spaces.get(decodeURIComponent(getMatch[1]));
          if (!sp) return json(res, 404, { code: "not_found" });
          const member = sp.members.find((m) => sameUser(m.userId, user.id));
          if (!member) return json(res, 403, { code: "forbidden" });
          return json(res, 200, toSpaceView(sp, member.role));
        }
        const addMemberMatch = /^\/([^/]+)\/members$/.exec(sub);
        if (addMemberMatch?.[1] && req.method === "POST") {
          const sp = spaces.get(decodeURIComponent(addMemberMatch[1]));
          if (!sp) return json(res, 404, { code: "not_found" });
          const caller = sp.members.find((m) => sameUser(m.userId, user.id));
          if (!caller || caller.role !== "owner") return json(res, 403, { code: "forbidden" });
          const b = await readBody(req);
          const uid = String(b.userId ?? "");
          const role = (b.role === "owner" || b.role === "viewer" ? b.role : "editor") as MockSpaceMember["role"];
          const targetUser = [...users.values()].find((x) => sameUser(x.id, uid));
          const idx = sp.members.findIndex((m) => sameUser(m.userId, uid));
          const next: MockSpaceMember = { userId: targetUser?.id ?? uid, ...(targetUser ? { email: targetUser.email } : {}), role };
          if (idx >= 0) sp.members[idx] = next;
          else sp.members.push(next);
          return json(res, 200, toSpaceView(sp, caller.role));
        }
        const memberMatch = /^\/([^/]+)\/members\/([^/]+)$/.exec(sub);
        if (memberMatch?.[1] && memberMatch?.[2] && req.method === "PATCH") {
          const sp = spaces.get(decodeURIComponent(memberMatch[1]));
          if (!sp) return json(res, 404, { code: "not_found" });
          const caller = sp.members.find((m) => sameUser(m.userId, user.id));
          if (!caller || caller.role !== "owner") return json(res, 403, { code: "forbidden" });
          const uid = decodeURIComponent(memberMatch[2]);
          const target = sp.members.find((m) => sameUser(m.userId, uid));
          if (!target) return json(res, 404, { code: "not_found" });
          const b = await readBody(req);
          target.role = (b.role === "owner" || b.role === "viewer" ? b.role : "editor") as MockSpaceMember["role"];
          return json(res, 200, toSpaceView(sp, caller.role));
        }
        if (memberMatch?.[1] && memberMatch?.[2] && req.method === "DELETE") {
          const sp = spaces.get(decodeURIComponent(memberMatch[1]));
          if (!sp) return json(res, 404, { code: "not_found" });
          const caller = sp.members.find((m) => sameUser(m.userId, user.id));
          if (!caller || caller.role !== "owner") return json(res, 403, { code: "forbidden" });
          const uid = decodeURIComponent(memberMatch[2]);
          sp.members = sp.members.filter((m) => !sameUser(m.userId, uid));
          return json(res, 200, toSpaceView(sp, caller.role));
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
    spaces,
    quotas,
    departments: [],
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
