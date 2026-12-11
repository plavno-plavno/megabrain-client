import type { ExecutorRequest, ExecutorResponse } from "../shared/executor-protocol.js";
import { abortTool, runTool } from "./run.js";

// Worker process for the local tool executor (design, decision 1): file operations and document parsing.
// Receives an already-validated request from main and re-checks the path itself.
const port = process.parentPort;
const send = (m: ExecutorResponse) => port.postMessage(m);

port.on("message", (e: { data: ExecutorRequest }) => {
  const m = e.data;
  if (m.kind === "ping") send({ kind: "pong", id: m.id, pid: process.pid });
  else if (m.kind === "abort") abortTool(m.id);
  else if (m.kind === "run") void runTool(m).then(send);
});
