import { createServer } from "node:http";
import { readFileSync, existsSync, writeFileSync, renameSync, appendFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

const port = Number(process.env.PORT || 15881);
const stateFile = "demo-state.json";
let state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { requested: false, corrected: false, posted: false, paid: false };
function save(patch) {
  const next = { ...state, ...patch };
  writeFileSync(stateFile + ".tmp", JSON.stringify(next));
  renameSync(stateFile + ".tmp", stateFile);
  state = next;
}
function mail() {
  const inbox = [
    {
      from: "Брокер • Восток",
      subject: "Партия S-781 · выпуск и накладная",
      attachments: [
        { file: "Выпуск УЧ-781.txt", text: "Брокер сообщает о выпуске демонстрационной партии S-781. Сверьте документы с фактом приёмки до оприходования." },
        { file: "Накладная N-781.txt", text: "Заказ S-781. Монитор Lumen 27, P-1002, 50 шт. Цена 180 EUR. Сумма 9 000 EUR." },
      ],
    },
  ];
  if (state.corrected)
    inbox.unshift({
      from: "Брокер • Восток",
      subject: "S-781 · исправление подтверждено",
      attachments: [
        { file: "Накладная N-781-2.txt", text: "Взамен N-781. Партия S-781. P-1002, 48 шт. по 180 EUR, всего 8 640 EUR." },
        { file: "Согласование УЧ-781-2.txt", text: "Поставщик подтвердил недостачу двух штук. Брокер подтвердил сверку по исправленным документам на 48 шт." },
      ],
    });
  return {
    inbox,
    outbox: state.requested
      ? [
          {
            to: "Брокер • Восток",
            subject: "S-781 · акт расхождений",
            text: readFileSync("draft.txt", "utf8"),
            attachment: "Акт А-17.txt",
            content: "S-781. План 50. Факт 48. Недостача 2 шт.",
          },
        ]
      : [],
  };
}
function accounting() {
  return {
    order: "S-781",
    sku: "P-1002",
    product: "Монитор Lumen 27",
    ordered: 50,
    received: 48,
    receipt: state.posted ? "Приход ПТ-781 • 48 шт. • 8 640 EUR" : "Не проведён",
    stock: state.posted ? 60 : 12,
    retailReserve: 15,
    bankRUB: [
      { invoice: "B-481", amount: 1210000 },
      { invoice: "B-482", amount: 252000 },
      { invoice: "B-483", amount: 112000 },
      ...(state.paid ? [{ invoice: "B-481", amount: 50000 }] : []),
    ],
  };
}
const crm = () => [
  { invoice: "B-481", client: "Арман · Алматы", sku: "P-1002", qty: 45, totalRUB: 1260000, stage: "К отгрузке" },
  { invoice: "B-482", client: "Ритм · Минск", totalRUB: 252000, stage: "Завершена" },
  { invoice: "B-483", client: "Дельта · Москва", totalRUB: 112000, stage: "Завершена" },
];
const tools = {
  "mail-sever": {
    read_mail: ["Почта. Входящие и исходящие по S-781 с полным текстом накладных и писем брокера. Вызывай заново для проверки изменений.", mail],
    send_act: [
      "Отправить акт А-17 и запрос исправления накладной S-781 только в локальный почтовый эмулятор. Внешней отправки нет.",
      () => {
        save({ requested: true });
        return mail().outbox[0];
      },
    ],
  },
  "onec-sever": {
    read_onec: ["1С. Заказ S-781, фактическая приёмка, проведённые остатки и банковские поступления по всем счетам в рублях.", accounting],
    post_receipt: [
      "Оприходовать S-781 по исправленной накладной N-781-2 один раз в учебной 1С. Только по явной просьбе.",
      () => {
        if (!state.corrected) throw Error("Нет подтверждения исправлений брокером");
        save({ posted: true });
        return accounting();
      },
    ],
  },
  "b24-sever": { read_deals: ["Битрикс24. Счета, сделки, суммы в рублях и заказы покупателей.", crm] },
};
function trace(action) {
  appendFileSync("activity.jsonl", JSON.stringify({ time: new Date().toISOString(), action, ...state }) + "\n");
}
const routes = ["/", "/mail", "/onec", "/b24", "/trace"];
const server = createServer(async (req, res) => {
  try {
    const host = "127.0.0.1:" + port;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== "http://" + host)) {
      res.writeHead(403);
      return res.end();
    }
    const path = new URL(req.url, "http://" + host).pathname;
    const connection = path.match(/^\/mcp\/([a-z0-9-]+)$/)?.[1];
    if (Object.hasOwn(tools, connection)) {
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" });
        return res.end();
      }
      const m = new McpServer({ name: connection, version: "1.0.0" });
      for (const [name, [description, run]] of Object.entries(tools[connection])) {
        if (!name.startsWith("read_") && process.env.DEMO_MCP_WRITES !== "1") continue;
        m.registerTool(name, { description, inputSchema: {}, annotations: { readOnlyHint: name.startsWith("read_"), idempotentHint: true, openWorldHint: false } }, async () => {
          const value = run();
          trace(name);
          return { content: [{ type: "text", text: JSON.stringify(value) }] };
        });
      }
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        transport.close();
        m.close();
      });
      await m.connect(transport);
      await transport.handleRequest(req, res);
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    if (req.method === "GET" && routes.includes(path)) {
      res.setHeader("content-type", "text/html; charset=utf-8");
      return res.end(readFileSync("index.html"));
    }
    if (req.method === "GET" && path === "/data") {
      res.setHeader("content-type", "application/json");
      return res.end(
        JSON.stringify({
          state,
          draft: readFileSync("draft.txt", "utf8"),
          mail: mail(),
          accounting: accounting(),
          crm: crm(),
          log: existsSync("activity.jsonl") ? readFileSync("activity.jsonl", "utf8").trim().split("\n").map(JSON.parse).slice(-15) : [],
        }),
      );
    }
    if (req.method === "POST" && req.headers["x-sever"] === "local" && req.headers.origin === "http://" + host) {
      if (path === "/send") {
        tools["mail-sever"].send_act[1]();
      } else if (path === "/post" && state.corrected) {
        tools["onec-sever"].post_receipt[1]();
      } else if (path === "/correction" && state.requested) save({ corrected: true });
      else if (path === "/payment" && state.posted) save({ paid: true });
      else {
        res.writeHead(409);
        return res.end();
      }
      trace(path);
      res.writeHead(204);
      return res.end();
    }
    res.writeHead(404);
    res.end();
  } catch (e) {
    console.error(String(e).slice(0, 120));
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
server.listen(port, "127.0.0.1", () => console.log("Демо 1С, Битрикс24 и почты на http://127.0.0.1:" + port));
