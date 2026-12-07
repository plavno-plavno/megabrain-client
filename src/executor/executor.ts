import type { ExecutorRequest, ExecutorResponse } from "../shared/executor-protocol.js";

// Служебный процесс исполнителя локальных инструментов (design, решение 1). Получает от main уже проверенный
// запрос и сам повторяет проверку пути; обработчики инструментов подключаются в группе задач 8.
const port = process.parentPort;
const send = (m: ExecutorResponse) => port.postMessage(m);

port.on("message", (e: { data: ExecutorRequest }) => {
  const m = e.data;
  if (m.kind === "ping") send({ kind: "pong", id: m.id, pid: process.pid });
});
