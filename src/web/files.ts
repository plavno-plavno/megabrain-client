import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ExecutorResponse, RunRequest } from "../shared/executor-protocol.js";
import { SpaceFilesError } from "../main/space-files.js";

let busy = 0;

export function storageAccess(origins: readonly string[]) {
  function check(raw: string) {
    const url = new URL(raw);
    if (!origins.includes(url.origin) || url.username || url.password) throw new SpaceFilesError("unavailable", "Storage origin not configured");
  }
  return {
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      check(input instanceof Request ? input.url : String(input));
      return fetch(input, { ...init, redirect: "error" });
    },
    executor: {
      async request(input: Omit<RunRequest, "id">): Promise<ExecutorResponse> {
        if (input.tool === "fs.upload") check((input.args as { uploadUrl: string }).uploadUrl);
        else if (!input.tool.startsWith("internal.")) throw new SpaceFilesError("unsupported", "Local tools are disabled");
        if (busy >= 6) throw new SpaceFilesError("unavailable", "Document service is busy");
        busy++;
        try {
          return await new Promise<ExecutorResponse>((resolve, reject) => {
            const child = fork(join(__dirname, "document-worker.cjs"), [], {
              env: { NODE_ENV: "production" },
              serialization: "advanced",
              execArgv: ["--max-old-space-size=512"],
              stdio: ["ignore", "ignore", "ignore", "ipc"],
            });
            const timer = setTimeout(() => child.kill("SIGKILL"), Math.min(input.timeoutMs + 2000, 120_000));
            const fail = () => reject(new SpaceFilesError("failed", "Document processing failed"));
            child.once("error", fail);
            child.once("exit", () => {
              clearTimeout(timer);
              fail();
            });
            child.once("message", resolve);
            child.send({ ...input, id: randomUUID() });
          });
        } finally {
          busy--;
        }
      },
    },
  };
}
