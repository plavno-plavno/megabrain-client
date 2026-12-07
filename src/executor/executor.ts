import type { ExecutorRequest, ExecutorResponse } from "../shared/executor-protocol.js";
import { abortTool, runTool } from "./run.js";

// Служебный процесс исполнителя локальных инструментов (design, решение 1): файловые операции и разбор документов.
// Получает от main уже проверенный запрос и сам повторяет проверку пути.
const port = process.parentPort;
const send = (m: ExecutorResponse) => port.postMessage(m);

port.on("message", (e: { data: ExecutorRequest }) => {
  const m = e.data;
  if (m.kind === "ping") send({ kind: "pong", id: m.id, pid: process.pid });
  else if (m.kind === "abort") abortTool(m.id);
  else if (m.kind === "run") void runTool(m).then(send);
});
