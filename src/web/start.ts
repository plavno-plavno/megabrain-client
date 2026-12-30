import { createWebServer } from "./server.js";

function endpoint(value: string, socket = false) {
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (!socket && url.pathname !== "/") ||
    (url.protocol !== (socket ? "wss:" : "https:") && !(local && url.protocol === (socket ? "ws:" : "http:")))
  )
    throw new Error("Expected HTTPS/WSS or loopback endpoint");
  return socket ? url.href : url.origin;
}

const port = Number(process.env.MB_WEB_PORT ?? 18550);
const origin = endpoint(process.env.MB_WEB_ORIGIN ?? "http://127.0.0.1:" + port);
const cortex = endpoint(process.env.MB_CORTEX_URL ?? "http://127.0.0.1:3100");
const gateway = endpoint(process.env.MB_GATEWAY_URL ?? "ws://127.0.0.1:18443/v1/connect", true);
const storage = (process.env.MB_WEB_STORAGE_ORIGINS ?? "")
  .split(",")
  .filter(Boolean)
  .map((s) => endpoint(s.trim()));
void createWebServer({ origin, cortex, gateway, storage }).then((server) => server.listen(port, "127.0.0.1", () => console.log("Meridian Web " + origin + "/app/")));
