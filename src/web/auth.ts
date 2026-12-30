import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { pkcePair } from "../main/session/oidc.js";
import type { Account } from "../main/session/session-manager.js";

const opaque = () => randomBytes(32).toString("base64url");
const credentials = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().positive(),
});
const login = credentials.extend({ user: z.object({ id: z.string().min(1), tenant: z.string().min(1), email: z.string() }) });
const clientId = "megabrain-web";
const lifetime = 8 * 3600;

export interface WebSession {
  readonly account: Account;
  readonly until: number;
  readonly reauthorize: Set<() => void>;
  readonly closeTabs: Set<() => void>;
  token: string;
  refresh: string;
  expires: number;
  refreshing?: Promise<void>;
}

function cookie(req: IncomingMessage, key: string) {
  return (
    req.headers.cookie
      ?.split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(key + "="))
      ?.slice(key.length + 1) ?? ""
  );
}

/** Single-instance web service. Credentials never cross the browser boundary. */
export class Sessions {
  private readonly active = new Map<string, WebSession>();
  private readonly pending = new Map<string, { verifier: string; state: string; until: number }>();
  private readonly prefix: string;
  constructor(
    private readonly origin: string,
    private readonly cortex: string,
  ) {
    this.prefix = origin.startsWith("https:") ? "__Secure-meridian-" : "meridian-dev-";
  }

  private setCookie(name: string, value: string, age: number) {
    return this.prefix + name + "=" + value + "; Path=/app/; HttpOnly; SameSite=Lax; Max-Age=" + age + (this.prefix.startsWith("__Secure-") ? "; Secure" : "");
  }

  private async exchange(fields: Record<string, string>) {
    const res = await fetch(this.cortex + "/oauth/token", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_id: clientId, ...fields }),
    });
    if (!res.ok) throw new Error("OAuth exchange failed");
    return res.json();
  }

  begin(res: ServerResponse, lang: string) {
    if (this.pending.size >= 2048) return res.writeHead(429).end();
    const { verifier, challenge } = pkcePair();
    const key = opaque(),
      state = opaque();
    this.pending.set(key, { verifier, state, until: Date.now() + 600_000 });
    const q = new URLSearchParams({
      client_id: clientId,
      response_type: "code",
      scope: "openid",
      redirect_uri: this.origin + "/app/auth/callback",
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      ui_locales: /^[a-z]{2}$/.test(lang) ? lang : "en",
    });
    res.writeHead(302, { location: this.cortex + "/oauth/authorize?" + q, "set-cookie": this.setCookie("login", key, 600) }).end();
  }

  async finish(req: IncomingMessage, res: ServerResponse, query: URLSearchParams) {
    const key = cookie(req, this.prefix + "login");
    const attempt = this.pending.get(key);
    const code = query.get("code");
    if (!attempt || attempt.until <= Date.now() || query.get("state") !== attempt.state || !code || code.length > 4096)
      return res.writeHead(400).end("Sign-in expired or cancelled. Return to Meridian and sign in again.");
    this.pending.delete(key);
    const data = login.parse(
      await this.exchange({
        grant_type: "authorization_code",
        redirect_uri: this.origin + "/app/auth/callback",
        code,
        code_verifier: attempt.verifier,
      }),
    );
    const old = this.read(req);
    if (old) this.end(old);
    const id = opaque();
    this.active.set(id, {
      account: { userId: data.user.id, tenant: data.user.tenant, email: data.user.email },
      token: data.access_token,
      refresh: data.refresh_token,
      expires: Date.now() + 1000 * data.expires_in,
      until: Date.now() + lifetime * 1000,
      closeTabs: new Set(),
      reauthorize: new Set(),
    });
    res.writeHead(303, { location: "/app/", "set-cookie": [this.setCookie("login", "", 0), this.setCookie("sid", id, lifetime)] }).end();
  }

  read(req: IncomingMessage) {
    const s = this.active.get(cookie(req, this.prefix + "sid"));
    return s && s.until > Date.now() ? s : undefined;
  }

  async ensure(s: WebSession) {
    if (!s.token || s.until <= Date.now()) throw new Error("Expired session");
    if (s.expires > Date.now() + 45_000) return;
    s.refreshing ??= this.exchange({ grant_type: "refresh_token", refresh_token: s.refresh })
      .then((raw) => {
        const next = credentials.parse(raw);
        if (!s.token) return;
        s.token = next.access_token;
        s.refresh = next.refresh_token;
        s.expires = Date.now() + 1000 * next.expires_in;
        for (const reconnect of s.reauthorize) reconnect();
      })
      .catch(() => this.end(s))
      .finally(() => {
        delete s.refreshing;
      });
    await s.refreshing;
    if (!s.token) throw new Error("Session revoked");
  }

  logout(req: IncomingMessage, res: ServerResponse) {
    const s = this.read(req);
    if (s) this.end(s);
    res.writeHead(204, { "set-cookie": this.setCookie("sid", "", 0) }).end();
  }

  end(s: WebSession) {
    if (!s.token) return;
    const token = s.token;
    s.token = s.refresh = "";
    for (const [id, session] of this.active) if (session === s) this.active.delete(id);
    for (const close of s.closeTabs) close();
    void fetch(this.cortex + "/api/v1/auth/logout", { method: "POST", headers: { authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(5000) }).catch(
      () => undefined,
    );
  }

  sweep() {
    for (const [k, v] of this.pending) if (v.until <= Date.now()) this.pending.delete(k);
    for (const s of this.active.values()) {
      if (s.until <= Date.now()) this.end(s);
      else if (s.closeTabs.size) void this.ensure(s).catch(() => this.end(s));
    }
  }
}
