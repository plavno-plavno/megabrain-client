import { ShareResponse, type ShareCommand } from "../../shared/file-sharing.js";
import { DirectAck, DirectHistory, DirectList, type DirectCommand } from "../../shared/direct.js";
import { RecurringTask, type TaskCommand } from "../../shared/recurring.js";
import { InviteReview, type InviteProposal, type InviteDecision } from "../../shared/approval-inbox.js";
import { z } from "zod";
import { UserQuotaSnapshot } from "../../shared/quotas.js";
import {
  SpaceDirectory,
  SpaceInvitation,
  SpaceRole,
  type SpaceAgentView,
  type SpaceConnectionView,
  type SpaceDetails,
  SpaceMemberView,
  type SpaceSummary,
} from "../../shared/spaces.js";
import { LoginError, OIDC_CLIENT_ID, OIDC_REDIRECT_URI } from "./oidc.js";

/** Role-based device policy (cortex `device-registry`): can only restrict access. */
export const DevicePolicy = z.object({
  allowRoots: z.boolean(),
  allowWrite: z.boolean(),
  uploadFileTypes: z.array(z.string().max(20)).max(200),
  canCreateSpace: z.boolean().optional(),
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
  /** Gmail or Outlook mailbox connected for notifications. */
  mailbox: z
    .object({ provider: MailProvider, address: z.string(), state: z.enum(["connected", "reauth_required"]) })
    .nullable()
    .default(null),
  /** Mail providers configured for this deployment. */
  mailProviders: z.array(MailProvider).default([]),
});
export type NotificationSettings = z.infer<typeof NotificationSettings>;
/** User settings: UI language, list of deployment languages, and right-to-left languages. */
const AvatarSettings = z.object({ avatarUrl: z.string().max(4096).nullable(), customAvatar: z.boolean() });
export const UserSettings = AvatarSettings.partial().extend({ language: z.string(), languages: z.array(z.string()).default([]), rtl: z.array(z.string()).default([]) });

export interface SessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
}

/** Cortex rejected the request: `status` and response code. */
export class CortexError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Remaining verification code attempts (phone number confirmation). */
    readonly attemptsLeft?: number,
  ) {
    super(message);
  }
}

/** Cortex HTTP client for sign-in, device registration, policy, and profile (endpoints — docs/cortex-api.md). */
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
        headers: { ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) },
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

  async uploadFileTypes(token: string) {
    const policy = await this.call("/api/v1/me/devices/upload-policy", { method: "GET", headers: { authorization: `Bearer ${token}` } }, DevicePolicy.pick({ uploadFileTypes: true }));
    return policy.uploadFileTypes;
  }

  getNotifications(token: string) {
    return this.call("/api/v1/me/notifications", { method: "GET", headers: { authorization: `Bearer ${token}` } }, NotificationSettings);
  }

  invitationReviews(token:string){
    return this.call("/api/v1/spaces/invitation-reviews",{method:"GET",headers:{authorization:"Bearer "+token}},z.array(InviteReview));
  }

  reviewAction(token:string, action:InviteProposal | InviteDecision){
    const {spaceId,...body}=action;
    const propose="userId" in body;
    return this.call("/api/v1/spaces/"+encodeURIComponent(spaceId)+"/invitation-reviews"+(propose?"":"/decision"),{
      method:"POST",headers:{authorization:"Bearer "+token},
      body:JSON.stringify(propose?{role:body.role,userId:numericUserId(body.userId)}:body),
    },z.object({ok:z.literal(true)}));
  }

  listRecurring(token: string, page: number) {
    return this.call("/api/v1/me/tasks?page=" + page, { method: "GET", headers: { authorization: "Bearer " + token } }, z.array(RecurringTask));
  }

  controlRecurring(token: string, command: TaskCommand) {
    return this.call(
      "/api/v1/me/tasks/control",
      { method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify(command) },
      z.object({ ok: z.literal(true) }),
    );
  }

  /** Notification channel; a new phone number is saved only after code verification. */
  saveNotifications(token: string, s: { channel: "email" | "whatsapp" }) {
    return this.call(
      "/api/v1/me/notifications",
      { method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ channel: s.channel }) },
      NotificationSettings,
    );
  }

  /** Provider mailbox sign-in URL: the client opens it in the system browser. */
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

  /** UI language from the user profile (translations live on the client; cortex stores the code). */
  setLanguage(token: string, language: string) {
    return this.call("/api/v1/me/settings", {
      method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ language }),
    }, UserSettings);
  }

  setAvatar(token: string, avatar: string | null) {
    return this.call("/api/v1/me/settings/avatar", {
      method: "PUT", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ avatar }),
    }, AvatarSettings);
  }

  getSettings(token: string) {
    return this.call("/api/v1/me/settings", { method: "GET", headers: { authorization: `Bearer ${token}` } }, UserSettings);
  }

  /** Renewable weighted token quotas snapshot; returns `null` when Cortex does not expose `/api/v1/me/quotas` (HTTP 404). */
  async getQuotas(token: string): Promise<UserQuotaSnapshot | null> {
    try {
      return await this.call("/api/v1/me/quotas", { method: "GET", headers: { authorization: `Bearer ${token}` } }, UserQuotaSnapshot);
    } catch (e) {
      if (e instanceof CortexError && e.status === 404) return null;
      throw e;
    }
  }

  requestTestNotification(token: string) {
    return this.call("/api/v1/me/notifications/test", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" }, z.object({ queued: z.boolean() }));
  }

  async listSpaces(token: string): Promise<SpaceSummary[]> {
    const r = await this.call("/api/v1/spaces", { method: "GET", headers: { authorization: `Bearer ${token}` } }, CortexSpacesList);
    const items = "spaces" in r ? r.spaces : r.data;
    return items.map((s) => ({
      id: s.id,
      ...(s.invitation ? { invitation: s.invitation } : {}),
      ...(s.slug ? { slug: s.slug } : {}),
      title: s.title,
      description: s.description ?? "",
      status: s.status ?? "active",
      role: s.role,
      unreadCount: s.unreadCount ?? 0,
      activeRunsCount: s.activeRunsCount ?? 0,
    }));
  }

  async fileShares(token: string, command: ShareCommand): Promise<ShareResponse> {
    const read = command.op === "action" && (command.action === "download" || command.action === "preview");
    const init = {
      method: "POST", headers: { authorization: "Bearer " + token },
      body: JSON.stringify(read ? { op: "action", id: command.id, action: "download" } : command),
    };
    const path = "/api/v1/file-shares";
    if (!read) return this.call(path, init, ShareResponse);
    const grant = await this.call(path, init, z.object({
      ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/), name: z.string(), size: z.number().int().max(25 * 1024 * 1024),
    }));
    const response = await this.fetchImpl(new URL(path + "/content", this.baseUrl), {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket: grant.ticket }),
      redirect: "error", signal: AbortSignal.timeout(60000),
    });
    if (!response.ok || Number(response.headers.get("content-length")) !== grant.size)
      throw new CortexError(response.status, "share_unavailable", "Unavailable");
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== grant.size) throw new Error("Incomplete download");
    return { name: grant.name, bytes: bytes.toString("base64") };
  }

  direct(token: string, command: DirectCommand) {
    const init = { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(command) };
    const path = "/api/v1/direct";
    if (command.op === "list") return this.call(path, init, DirectList);
    if (command.op === "history") return this.call(path, init, DirectHistory);
    return this.call(path, init, DirectAck);
  }

  async getSpaceDirectory(token: string, req?: { q?: string; departmentId?: number }): Promise<SpaceDirectory> {
    const qs = new URLSearchParams();
    if (req?.q?.trim()) qs.set("q", req.q.trim());
    if (req?.departmentId !== undefined) qs.set("departmentId", String(req.departmentId));
    const qStr = qs.toString();
    return this.call(
      `/api/v1/spaces/directory${qStr ? `?${qStr}` : ""}`,
      { method: "GET", headers: { authorization: `Bearer ${token}` } },
      SpaceDirectory,
    );
  }

  async getSpace(token: string, spaceId: string): Promise<SpaceDetails> {
    const r = await this.call(`/api/v1/spaces/${encodeURIComponent(spaceId)}`, { method: "GET", headers: { authorization: `Bearer ${token}` } }, CortexSpaceCard);
    return toSpaceDetails(r);
  }

  async createSpace(token: string, req: { title: string; description?: string }): Promise<SpaceDetails> {
    const r = await this.call(
      "/api/v1/spaces",
      { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(req) },
      CortexSpaceCard,
    );
    return toSpaceDetails(r);
  }

  async addSpaceMember(token: string, spaceId: string, req: { userId: string; role: z.infer<typeof SpaceRole> }): Promise<SpaceDetails> {
    const numeric = numericUserId(req.userId);
    const body = numeric !== undefined ? { userId: numeric, role: req.role } : { userId: req.userId, role: req.role };
    const r = await this.call(
      `/api/v1/spaces/${encodeURIComponent(spaceId)}/members`,
      { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) },
      CortexSpaceMutation,
    );
    const parsed = CortexSpaceCard.safeParse(r);
    return parsed.success ? toSpaceDetails(parsed.data) : this.getSpace(token, spaceId);
  }

  async updateSpaceMemberRole(token: string, spaceId: string, userId: string, role: z.infer<typeof SpaceRole>): Promise<SpaceDetails> {
    const targetId = numericUserId(userId) ?? userId;
    const r = await this.call(
      `/api/v1/spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(String(targetId))}`,
      { method: "PATCH", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ role }) },
      CortexSpaceMutation,
    );
    const parsed = CortexSpaceCard.safeParse(r);
    return parsed.success ? toSpaceDetails(parsed.data) : this.getSpace(token, spaceId);
  }

  async removeSpaceMember(token: string, spaceId: string, userId: string): Promise<SpaceDetails> {
    const targetId = numericUserId(userId) ?? userId;
    const r = await this.call(
      `/api/v1/spaces/${encodeURIComponent(spaceId)}/members/${encodeURIComponent(String(targetId))}`,
      { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
      CortexSpaceMutation,
    );
    const parsed = CortexSpaceCard.safeParse(r);
    return parsed.success ? toSpaceDetails(parsed.data) : this.getSpace(token, spaceId);
  }
}

function numericUserId(raw: string): number | undefined {
  const m = /^(?:user:)?(\d+)$/.exec(raw.trim());
  if (!m || !m[1]) return undefined;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

const CortexSpaceSummaryItem = z.object({
  id: z.string().min(1),
  slug: z.string().optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  status: z.enum(["active", "archived"]).optional(),
  role: SpaceRole,
  invitation: SpaceInvitation.optional(),
  unreadCount: z.number().int().nonnegative().optional(),
  activeRunsCount: z.number().int().nonnegative().optional(),
});

const CortexSpacesList = z.union([
  z.object({ spaces: z.array(CortexSpaceSummaryItem) }),
  z.object({ data: z.array(CortexSpaceSummaryItem) }),
]);

const CortexSpaceCard = z.object({
  id: z.string().min(1),
  slug: z.string().optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  status: z.enum(["active", "archived"]).optional(),
  quotaBytes: z.number().int().positive().optional(),
  role: SpaceRole.nullable().optional(),
  members: z
    .array(
      z.object({
        userId: z.union([z.number(), z.string()]),
        avatarUrl: SpaceMemberView.shape.avatarUrl,
        departmentId: z.number().int().positive().nullable().optional(),
        departmentName: z.string().nullable().optional(),
        departmentPath: z.string().nullable().optional(),
        ref: z.string().optional(),
        email: z.string().optional(),
        name: z.string().nullable().optional(),
        active: z.boolean().optional(),
        role: SpaceRole,
        addedBy: z.string().optional(),
        addedAt: z.string().optional(),
      }),
    )
    .default([]),
  agents: z
    .array(
      z.object({
        agentId: z.string(),
        title: z.string().optional(),
        status: z.enum(["active", "stopped"]).optional(),
        currentVersion: z.number().int().positive().nullable().optional(),
      }),
    )
    .default([]),
  connections: z
    .array(
      z.object({
        connectionId: z.string(),
        title: z.string().optional(),
        kind: z.string().optional(),
        status: z.enum(["open", "closed"]).optional(),
        requiresApproval: z.boolean().optional(),
        allowedTools: z.array(z.string()).nullable().optional(),
      }),
    )
    .default([]),
});

const CortexSpaceMutation = z.union([CortexSpaceCard, z.record(z.string(), z.unknown())]);

function toSpaceDetails(r: z.infer<typeof CortexSpaceCard>): SpaceDetails {
  const members: SpaceMemberView[] = r.members.map((m) => ({
    userId: m.ref ?? String(m.userId),
    ...(m.avatarUrl ? { avatarUrl: m.avatarUrl } : {}),
    departmentId: m.departmentId,
    departmentName: m.departmentName,
    departmentPath: m.departmentPath,
    ...(m.ref ? { ref: m.ref } : {}),
    ...(m.email ? { email: m.email } : {}),
    name: m.name ?? m.email ?? m.ref ?? String(m.userId),
    active: m.active ?? true,
    role: m.role,
    ...(m.addedBy ? { addedBy: m.addedBy } : {}),
    ...(m.addedAt ? { addedAt: m.addedAt } : {}),
  }));
  const agents: SpaceAgentView[] = r.agents.map((a) => ({
    agentId: a.agentId,
    title: a.title ?? a.agentId,
    status: a.status ?? "active",
    ...(a.currentVersion !== undefined ? { currentVersion: a.currentVersion } : {}),
  }));
  const connections: SpaceConnectionView[] = r.connections.map((c) => ({
    connectionId: c.connectionId,
    title: c.title ?? c.connectionId,
    kind: c.kind ?? "mcp",
    status: c.status ?? "open",
    requiresApproval: c.requiresApproval ?? true,
    ...(c.allowedTools !== undefined ? { allowedTools: c.allowedTools } : {}),
  }));
  return {
    id: r.id,
    ...(r.slug ? { slug: r.slug } : {}),
    title: r.title,
    description: r.description ?? "",
    status: r.status ?? "active",
    ...(r.quotaBytes !== undefined ? { quotaBytes: r.quotaBytes } : {}),
    role: r.role ?? "viewer",
    members,
    agents,
    connections,
  };
}

const tokens = (t: z.infer<typeof TokenResponse>): SessionTokens => ({ accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000 });
