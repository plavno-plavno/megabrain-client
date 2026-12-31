import { createClientApi, type ClientTransport } from "../shared/client-api.js";
import { languageFromLocale, isRtl } from "../shared/i18n.js";
import type { ApprovalView, UiEvent } from "../shared/ui.js";

const signedIn = document.currentScript?.getAttribute("data-auth") === "yes";
const locale = languageFromLocale(navigator.language) ?? "en";
const listeners = new Set<(event: unknown) => void>();
const approvals = new Set<() => void>();
let current: ApprovalView | null = null;
const empty = {
  status: { session: { state: "signed_out", ephemeral: false }, connection: "idle", policy: null },
  dialog: { items: [], tasks: {}, approvals: {} },
  roots: [],
  filesEnabled: false,
};
const pending = new Map<number, (value: unknown) => void>();
let seq = 0;
let socket: WebSocket | undefined;

function fallback(channel: string) {
  switch (channel) {
    case "settings.getLanguage":
      return { language: locale, rtl: isRtl(locale) };
    case "state.get":
      return empty;
    case "dialog.send":
      return { sent: false, clientMessageId: crypto.randomUUID() };
    case "space.attachBuffers":
      return [];
    case "quotas.get":
    case "update.get":
      return null;
    case "task.cancel":
    case "approval.open":
    case "approval.decide":
    case "dialog.retry":
      return false;
    default:
      return { ok: false, error: { code: "unavailable", message: "Meridian Web" } };
  }
}

function connect() {
  const ws = (socket = new WebSocket(location.origin.replace(/^http/, "ws") + "/app/socket"));
  ws.onmessage = ({ data }) => {
    const packet = JSON.parse(data);
    if (packet.event) for (const listener of listeners) listener(packet.event);
    else if ("approval" in packet) {
      current = packet.approval;
      for (const notify of approvals) notify();
    } else pending.get(packet.id)?.(packet);
  };
  ws.onclose = ({ code }) => {
    for (const resolve of pending.values()) resolve(null);
    if (code === 4001) {
      location.replace("/app/");
      return;
    }
    // Never automatically repeat a user action when a tab loses its socket.
    for (const listener of listeners)
      listener({ kind: "status", status: { session: { state: "signed_in", ephemeral: false }, connection: "offline", policy: { allowRoots: false } } } satisfies UiEvent);
    if (document.visibilityState === "visible" && navigator.onLine) setTimeout(recover, 2000);
    else {
      window.addEventListener("online", recover, { once: true });
      document.addEventListener("visibilitychange", recover, { once: true });
    }
  };
  return ws;
}

function recover() {
  if (socket?.readyState !== WebSocket.CLOSED) return;
  if (document.visibilityState !== "visible" || !navigator.onLine) return;
  // A fresh snapshot is required because tab subscriptions no longer exist.
  if (!Array.from(document.querySelectorAll("textarea")).some((el) => el.value.trim())) location.reload();
}

function rpc(channel: string, args: unknown[], file?: File) {
  if (!signedIn) return Promise.resolve(fallback(channel));
  const ws = socket ?? connect();
  const id = ++seq;
  return new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => finish(null), 120000);
    function finish(response: unknown) {
      clearTimeout(timer);
      pending.delete(id);
      const result = response as { value?: unknown; error?: string } | null;
      resolve(result && !result.error ? result.value : fallback(channel));
    }
    pending.set(id, finish);
    const write = () => {
      if (!pending.has(id)) return;
      if (ws.readyState !== WebSocket.OPEN) return finish(null);
      if (file) ws.send(new Blob([JSON.stringify({ id, name: file.name || "attachment", target: args[0] ?? {} }) + "\n", file]));
      else ws.send(JSON.stringify({ id, channel, args }));
    };
    if (ws.readyState === WebSocket.CONNECTING) ws.addEventListener("open", write, { once: true });
    else write();
  });
}

const attach: ClientTransport["attachDroppedFiles"] = async (files, target) => {
  const ids: string[] = [];
  for (const file of files.slice(0, 10)) {
    if (file.size > 50 * 1024 * 1024) {
      for (const listener of listeners) listener({ kind: "attachment", ...target, name: file.name, id: crypto.randomUUID(), size: file.size, state: "failed", error: "too_large" });
      continue;
    }
    ids.push(...((await rpc("space.attachBuffers", [target], file)) as string[]));
  }
  return ids;
};

function pick(target?: Parameters<typeof attach>[1]) {
  return new Promise<string[]>((resolve) => {
    const picker = document.createElement("input");
    picker.type = "file";
    picker.multiple = true;
    picker.onchange = () => resolve(attach(Array.from(picker.files ?? []), target));
    picker.oncancel = () => resolve([]);
    picker.click();
  });
}

function openLink(raw: string) {
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return false;
    window.open(url.href, "_blank", "noopener,noreferrer");
    return true;
  } catch {
    return false;
  }
}

const bridge = createClientApi({
  attachDroppedFiles: attach,
  subscribe(channel, listener) {
    if (channel === "ui.event") listeners.add(listener);
    return () => listeners.delete(listener);
  },
  async invoke(channel, ...args) {
    switch (channel) {
      case "lock.state":
        return { signedIn, locked: false, configured: false, minutes: 0, retryAt: 0 };
      case "session.login":
        location.assign("/app/auth/login?lang=" + locale);
        return { ok: true };
      case "session.logout": {
        const response = await fetch("/app/auth/logout", { method: "POST" });
        if (response.ok) location.replace("/app/");
        return { ok: response.ok };
      }
      case "link.open":
        return openLink((args[0] as { url: string }).url);
      case "space.attachPick":
        return pick(args[0] as Parameters<typeof attach>[1]);
      case "fileShares.command": {
        const r = await rpc(channel, args) as {ok:boolean;value:import("../shared/file-sharing.js").ShareResponse};
        if (!r.ok || (args[0] as {action?:string}).action !== "download" || r.value.bytes === undefined) return r;
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([Uint8Array.from(atob(r.value.bytes), c=>c.charCodeAt(0))], {type:"application/octet-stream"}));
        a.download = r.value.name ?? "file";
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
        return {ok:true, value:{}};
      }
      case "space.open":
      case "space.save": {
        const result = (await rpc("space.save", args)) as { ok: boolean; value: string };
        if (!result.ok) return result;
        const data = Uint8Array.from(atob(result.value), (c) => c.charCodeAt(0));
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
        a.download = (args[0] as { path: string }).path.split("/").at(-1) ?? "file";
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        return { ok: true };
      }
      case "settings.connectMailbox": {
        const result = (await rpc(channel, args)) as { ok: boolean; value: { url: string } };
        if (!result.ok) return result;
        return { ok: openLink(result.value.url), value: true };
      }
      case "update.get":
        return null;
      case "update.restart":
        return false;
      default:
        return rpc(channel, args);
    }
  },
});
Object.assign(globalThis, {
  megabrain: { ...bridge, capabilities: { browserLogin: true, localFiles: false, localLock: false, nativePreview: false, embeddedApprovals: true } },
  megabrainApproval: {
    current: async () => current,
    decide: (decision: string, requestId:string) => (current?.requestId===requestId ? rpc("approval.decide", [requestId, decision]) : Promise.resolve(false)),
    language: async () => locale,
    onChange: (listener: () => void) => {
      approvals.add(listener);
      return () => approvals.delete(listener);
    },
  },
});
