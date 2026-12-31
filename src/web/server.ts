import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { staticSite } from "../main/app-protocol.js";
import { Sessions } from "./auth.js";
import { createTab, type WebConfig } from "./runtime.js";

const rpc = z.object({ id: z.number().int().positive(), channel: z.string().min(1).max(80), args: z.array(z.unknown()).max(4) }).strict();
const MB = 1024 * 1024;
function decode(buffer: Buffer, binary: boolean) {
  if (!binary) {
    if (buffer.length > 8 * MB) throw Error("Too large");
    return rpc.parse(JSON.parse(buffer.toString()));
  }
  // File metadata, a newline and one binary payload. No path supplied by the client.
  const boundary = buffer.indexOf(10);
  if (boundary < 1 || boundary > 4096) throw Error("Invalid attachment");
  const { id, name, target } = z
    .object({ id: z.number().int().positive(), name: z.string(), target: z.record(z.string(), z.string()) })
    .strict()
    .parse(JSON.parse(buffer.subarray(0, boundary).toString()));
  return { id, channel: "space.attachBuffers", args: [{ ...target, files: [{ name, data: buffer.subarray(boundary + 1) }] }] };
}

export async function createWebServer(config: WebConfig) {
  const site = await staticSite(join(process.cwd(), "renderer/out"));
  const adapter = await readFile(join(__dirname, "browser.js"));
  const sessions = new Sessions(config.origin, config.cortex);
  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("x-content-type-options", "nosniff");
    try {
      const url = new URL(req.url ?? "/", config.origin);
      if (url.origin !== config.origin) return res.writeHead(400).end();
      const path = url.pathname;
      if (path === "/app/auth/logout" && req.method === "POST" && req.headers.origin === config.origin) return sessions.logout(req, res);
      if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
      if (path === "/app/auth/login" && req.method === "GET") return sessions.begin(res, url.searchParams.get("lang") ?? "en");
      if (path === "/app/auth/callback" && req.method === "GET") return await sessions.finish(req, res, url.searchParams);
      if (path === "/app/healthz") return res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      if (path === "/app/browser.js") return res.writeHead(200, { "content-type": "text/javascript" }).end(adapter);
      if (path === "/app") return res.writeHead(308, { location: "/app/" }).end();
      if (path !== "/app/" && !/^\/(?:_next\/static|media)\//.test(path)) return res.writeHead(404).end();
      const asset = await site.serve("app://ui" + (path === "/app/" ? "/" : path));
      if (path !== "/app/") {
        if (asset.headers["content-security-policy"]) return res.writeHead(404).end();
        return res.writeHead(asset.status, asset.headers).end(asset.body);
      }
      const socketOrigin = config.origin.replace(/^http/, "ws");
      const csp = asset.headers["content-security-policy"]!.replace("connect-src 'self'", "connect-src 'self' " + socketOrigin);
      // Run before hydration, just as contextBridge runs before the Electron renderer.
      const script = '<script src="/app/browser.js" data-auth="' + (sessions.read(req) ? "yes" : "no") + '"></script>';
      res.writeHead(asset.status, { ...asset.headers, "content-security-policy": csp }).end(asset.body.toString().replace("<head>", "<head>" + script));
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end("Meridian is unavailable. Please retry sign-in.");
    }
  });

  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 50 * MB + 4097 });
  const alive = new WeakSet<WebSocket>();
  const timer = setInterval(() => {
    sessions.sweep();
    for (const ws of wss.clients) {
      if (!alive.has(ws)) {
        ws.terminate();
        continue;
      }
      alive.delete(ws);
      ws.ping();
    }
  }, 20000);
  timer.unref();
  server.on("close", () => clearInterval(timer));
  server.on("upgrade", (req, socket, head) => {
    const deny = () => socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    const s = sessions.read(req);
    if (!s || req.url !== "/app/socket" || req.headers.origin !== config.origin || s.closeTabs.size >= 12) {
      deny();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const send = (packet: unknown) => {
        if (ws.readyState !== WebSocket.OPEN || !s.token) return;
        if (ws.bufferedAmount > 16 * MB) {
          ws.close(1013);
          return;
        }
        ws.send(JSON.stringify(packet));
      };
      alive.add(ws);
      ws.on("pong", () => alive.add(ws));
      const close = () => ws.close(4001);
      s.closeTabs.add(close);
      const tab = createTab(config, s, () => sessions.end(s), send);
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        s.closeTabs.delete(close);
        tab.close();
      });
      let running = 0;
      const ready = sessions.ensure(s).then(() => (ws.readyState === WebSocket.OPEN ? tab.start() : undefined));
      void ready.catch(() => ws.close(1011));
      ws.on("message", async (data, binary) => {
        if (!Buffer.isBuffer(data) || running >= 48) {
          ws.close(1008);
          return;
        }
        let id: number | undefined;
        running++;
        try {
          const msg = decode(data, binary);
          id = msg.id;
          await ready;
          if (ws.readyState !== WebSocket.OPEN) return;
          await sessions.ensure(s);
          const value = await tab.invoke(msg.channel, msg.args, id);
          send({ id, value });
        } catch {
          if (id) send({ id, error: "unavailable" });
          else ws.close(1008);
        } finally {
          running--;
        }
      });
    });
  });
  return server;
}
