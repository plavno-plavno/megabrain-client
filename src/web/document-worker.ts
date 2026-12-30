import type { RunRequest } from "../shared/executor-protocol.js";
import { runTool } from "../executor/run.js";

// One bounded, credential-free process per document. No RPC from the browser lands here.
process.once("message", async (request: RunRequest) => {
  const result = await runTool(request);
  process.send?.(result, () => process.exit(0));
});
