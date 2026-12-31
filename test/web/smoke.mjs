/* global URL, setTimeout, process, fetch, window, document, File, console */
// Runs the built renderer and real BFF in Chromium against isolated Cortex and Gateway fixtures.
import { chromium } from "@playwright/test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocketServer, WebSocket } from "ws";

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}
const fields = {};
const token = "fixture-access-for-web";
const fixture = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, upstream);
  const send = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
  if (pathname === "/oauth/authorize") {
    fields.redirect = searchParams.get("redirect_uri");
    fields.challenge = searchParams.get("code_challenge");
    assert.equal(searchParams.get("client_id"), "megabrain-web");
    return res.writeHead(302, { location: fields.redirect + "?code=test-only&state=" + searchParams.get("state") }).end();
  }
  if (pathname === "/oauth/token") {
    let body = "";
    for await (const part of req) body += part;
    const data = JSON.parse(body);
    assert.equal(data.redirect_uri, fields.redirect);
    assert.equal(createHash("sha256").update(data.code_verifier).digest("base64url"), fields.challenge);
    return send({ access_token: token, refresh_token: "fixture-refresh", expires_in: 900, user: { id: "user:7", tenant: "acme", email: "editor@example.test" } });
  }
  if (pathname === "/upload") {
    fields.uploaded = "";
    for await (const part of req) fields.uploaded += part;
    return res.writeHead(200).end();
  }
  if (req.headers.authorization !== "Bearer " + token) return res.writeHead(401).end();
  if (pathname === "/api/v1/me/devices/upload-policy") return send({ uploadFileTypes: ["txt"] });
  if (pathname === "/api/v1/me/settings") return send({ language: "ru" });
  if (pathname === "/api/v1/spaces/spc_team") return send({ id:"spc_team",title:"Отдел продаж",role:"editor",members:[],agents:[],connections:[] });
  if (pathname === "/api/v1/spaces") return send({ spaces: [{ id: "spc_team", title: "Отдел продаж", role: "editor" }] });
  if (pathname === "/api/v1/spaces/invitation-reviews") return send([]);
  if (pathname === "/api/v1/me/tasks")
    return send([
      {
        id: "task/acme/web",
        title: "Отгрузка 48291",
        context: "none",
        agentId: "harness",
        status: "waiting",
        revision: 7,
        trigger: { kind: "event", fallbackMinutes: 15 },
        mode: "code",
        action: "transfer",
        source: { name: "orders", object: "48291" },
        checks: 25,
        calls: 0,
        maxCalls: 0,
        tokens: 0,
        matches: 0,
        skipped: 24,
        history: [],
        expiresAt: "2027-02-10T00:00:00Z",
        stale: false,
      },
    ]);
  if (pathname === "/api/v1/auth/logout") fields.revoked = true;
  return send({});
});
const upstream = await listen(fixture);
const gateway = new WebSocketServer({ server: fixture });
gateway.on("connection", (ws, req) => {
  assert.equal(req.headers.authorization, "Bearer " + token);
  ws.on("message", (data) => {
    const m = JSON.parse(data);
    const reply = (type, details) => ws.send(JSON.stringify({ requestId: m.requestId, type, ...details }));
    switch (m.type) {
      case "stream.resume":
        assert.equal(m.approvalInbox,true);
        fields.prompt??=()=>{
          fields.row={tool:"mail.send",requestId:"run|1",scope:"call",runId:"run",initiatedBy:"user:7",spaceId:"spc_team",threadId:"orders",at:new Date().toISOString(),args:{subject:"Shipment 48291"}};
          reply("approval.inbox",{items:[fields.row,{...fields.row,initiatedBy:"user:8",requestId:"run|2",args:{subject:"foreign"}}]});
        };
        break;
      case "approval.decision":
        fields.decision=m;
        return reply("approval.inbox",{items:[{...fields.row,outcome:"approved",args:{}}]});
      case "client.hello":
        fields.hello = m;
        break;
      case "spaces.unread.sync":
        return reply("spaces.unread.snapshot", { spaces: [] });
      case "conversations.switch":
        fields.switched = m;
        return reply("conversations.switched", { conversationId: "conv-new", messages: [] });
      case "conversations.list":
        return reply("conversations.listing", { currentId: "conv-web", conversations: [] });
      case "files.list":
        return reply("files.listing", { files: [] });
      case "files.upload":
        return reply("files.upload.ready", {
          uploadId: "upload-1",
          url: upstream + "/upload",
          targetPath: "inbox/test.txt",
          expiresAt: new Date(Date.now() + 60000).toISOString(),
          maxBytes: 1024,
        });
      case "files.upload.confirm":
        return reply("files.uploaded", {
          file: { path: "inbox/test.txt", mediaType: "text/plain", createdAt: new Date().toISOString(), size: m.size, author: { user: "user:7" } },
        });
      case "threads.list":
        return reply("threads.listing",{spaceId:m.spaceId,threads:[{id:"orders",spaceId:m.spaceId,title:"Заявки",updatedAt:new Date().toISOString(),messageCount:1,latestSeq:1}]});
      case "space.subscribe":
        if(!m.cursor)reply("stream.snapshot",{spaceId:m.spaceId,threadId:m.threadId,cursor:"101-0",hasOlder:false,tasks:[],pendingApprovals:[],messages:[{role:"user",id:"msg-origin",author:{kind:"user",id:"user:7",name:"Editor"},seq:1,text:"Замер открытия"}]});
        return;
      case "user.message": {
        if(m.spaceId){
          const seq=fields.counter=(fields.counter??1)+1;
          return reply("thread.message",{spaceId:m.spaceId,threadId:m.threadId,cursor:(100+seq)+"-0",seq,messageId:m.clientMessageId,text:m.text,author:{kind:"user",id:"user:7",name:"Editor"}});
        }
        fields.sent = m;
        reply("assistant.delta", { responseId: "a1", cursor: "c1", text: "Проверяю" });
        setTimeout(() => reply("assistant.message", { responseId: "a1", cursor: "c2", text: "Отгрузка в реестре." }), 500);
        break;
      }
    }
  });
});
const probe = createServer();
const origin = await listen(probe);
await new Promise((resolve) => probe.close(resolve));
const proc = spawn(process.execPath, ["dist/web/start.cjs"], {cwd:process.env.MB_WEB_BUILD_DIR ?? process.cwd(),
  stdio: "inherit",
  env: {
    ...process.env,
    MB_WEB_PORT: new URL(origin).port,
    MB_CORTEX_URL: upstream,
    MB_WEB_ORIGIN: origin,
    MB_WEB_STORAGE_ORIGINS: upstream,
    MB_GATEWAY_URL: upstream.replace("http:", "ws:") + "/v1/connect",
  },
});
const browser = await chromium.launch();
const page = await browser.newPage({ locale: "ru-RU", viewport: { width: 1440, height: 900 } });
if (process.env.MB_WEB_PERF) await page.routeWebSocket("**/app/socket",ws=>{
  const server=ws.connectToServer();
  ws.onMessage(data=>server.send(data));
  server.onMessage(data=>setTimeout(()=>ws.send(data),90));
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(8000);
try {
  for (let i = 0; i < 50; i++) {
    if (
      await fetch(origin + "/app/healthz")
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    await sleep(100);
  }
  assert.equal((await fetch(origin + "/app/auth/callback?code=bad&state=bad")).status, 400);
  await page.goto(origin + "/app/");
  await page.getByTestId("login-button").click();
  await page.getByTestId("space-nav-item").filter({ hasText: "Отдел продаж" }).waitFor();
  assert.equal(await page.getByTestId("nav-folders").count(), 0);
  assert.equal(await page.getByTestId("nav-log").count(), 0);
  await page.waitForFunction(async () => (await window.megabrain.getState()).status.connection === "online");
  assert.deepEqual(fields.hello.roots, []);
  assert.deepEqual(fields.hello.capabilities, []);
  assert.equal(await page.evaluate(() => document.cookie), "");
  const apiState = await page.evaluate(() => window.megabrain.getState());
  assert(!JSON.stringify(apiState).includes(token));
  if (process.env.MB_WEB_PERF) {
    const { runSpaceBenchmark } = await import("./space-benchmark.mjs");
    await runSpaceBenchmark(page, process.env.MB_WEB_PERF);
    assert.deepEqual(errors, []);
  } else {
  const sid = (await page.context().cookies()).find((c) => c.name.endsWith("-sid"));
  assert(sid?.httpOnly);
  const cookie = sid.name + "=" + sid.value;
  const bad = new WebSocket(origin + "/app/socket", { origin: "https://wrong.example", headers: { cookie } });
  const [err] = await once(bad, "error");
  assert.match(err.message, /403/);
  const raw = new WebSocket(origin + "/app/socket", { origin, headers: { cookie } });
  await once(raw, "open");
  const reply = new Promise((resolve) =>
    raw.on("message", (data) => {
      if (JSON.parse(data).id === 1) resolve(JSON.parse(data));
    }),
  );
  raw.send(JSON.stringify({ id: 1, channel: "roots.pick", args: [] }));
  assert.equal((await reply).error, "unavailable");
  raw.close();
  const composer = page.getByTestId("composer").locator("textarea");
  await composer.fill("Покажи, где подключить контекст");
  await composer.press("Enter");
  await page.locator('[data-atlas="attach-context"][data-atlas-highlight="true"]').waitFor();
  assert.equal(fields.sent, undefined);
  await page.keyboard.press("Escape");
  await page.getByTestId("atlas-feedback").waitFor({state:"hidden"});
  assert.equal(await page.getByTestId("atlas-nav").count(), 0);
  await composer.fill("ты можешь меня перекниуть в новый диалог отсюда");
  await composer.press("Enter");
  await page.locator('[data-atlas="private-input"][data-atlas-highlight="true"]').waitFor();
  assert.deepEqual(Object.keys(fields.switched).sort(), ["requestId", "type"]);
  assert.equal(fields.sent, undefined);
  assert.equal(await composer.inputValue(), "");
  await composer.fill("Проверь отгрузку");
  await composer.press("Enter");
  await page.getByText("Проверяю", { exact: true }).first().waitFor();
  await page.getByText("Отгрузка в реестре.", { exact: true }).first().waitFor();
  assert.equal(fields.sent.text, "Проверь отгрузку");
  assert.equal(await page.getByText("Проверь отгрузку", { exact: true }).count(), 1);
  const attachment = await page.evaluate(
    async () =>
      new Promise((resolve) => {
        const off = window.megabrain.onEvent((e) => {
          if (e.kind === "attachment" && e.state !== "uploading") {
            off();
            resolve(e);
          }
        });
        void window.megabrain.attachDropped([new File(["order:42"], "test.txt")]);
      }),
  );
  assert.equal(attachment.state, "ready", JSON.stringify(attachment));
  assert.equal(fields.uploaded, "order:42");
  await page.getByTestId("nav-tasks").click();
  await page.getByText("Отгрузка 48291", { exact: true }).first().waitFor();
  fields.prompt();
  await page.getByTestId("approval-count").waitFor();
  assert.equal(await page.getByTestId("approval-count").innerText(),"1");
  await page.getByTestId("nav-approvals").click();
  await page.getByTestId("approval-list").getByText("mail.send").waitFor();
  assert(!JSON.stringify(await page.evaluate(()=>window.megabrain.getState())).includes("foreign"));
  await page.getByTestId("approval-list").getByRole("button",{name:"Рассмотреть"}).click();
  await page.getByTestId("approval-args").waitFor(); assert.match(await page.getByTestId("approval-args").innerText(),/Shipment 48291/);
  await page.getByTestId("approval-approve").click();
  await page.getByTestId("approval-count").waitFor({state:"hidden"});
  assert.equal(fields.decision.requestId,"run|1");
  await page.getByTestId("approval-list").getByRole("button",{name:"История"}).click();
  await page.getByTestId("approval-list").getByText("mail.send").waitFor();
  await page.getByTestId("logout").click();
  await page.getByTestId("login-button").waitFor();
  assert(fields.revoked);
  assert.deepEqual(errors, []);
  console.log("Passed: OAuth PKCE, session isolation, origin check, native method denial, Spaces, streaming, file upload, Jobs, logout");
  }
} catch (e) {
  console.error(errors, (await page.locator("body").innerText()).slice(0, 420));
  throw e;
} finally {
  await browser.close();
  proc.kill();
  for (const c of gateway.clients) c.terminate();
  gateway.close();
  fixture.close();
  fixture.closeAllConnections();
}
