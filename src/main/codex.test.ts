import { expect, it } from "vitest";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { checkout, repository, taskMcp, codex } from "./codex.js";

it("copies committed files only, with no upstream or shared Git directory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meridian-test-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    git("init", "-q");
    const file = join(dir, "code");
    await writeFile(file, "base");
    git("add", "code");
    git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "base");
    const { root, head } = await repository(dir);
    await writeFile(file, "dirty");
    const copy = join(dir, "checkout");
    await checkout(root, head, copy);
    expect(await readFile(join(copy, "code"), "utf8")).toBe("base");
    expect(git("-C", copy, "remote")).toBe("");
    await writeFile(join(copy, "code"), "changed");
    expect(await readFile(file, "utf8")).toBe("dirty");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("MCP offers one read-only tool and rejects arbitrary paths", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meridian-mcp-"));
  try {
    const script = join(dir, "server.cjs");
    await writeFile(script, taskMcp);
    const context = JSON.stringify({ brief: "test", discussion: [] });
    await writeFile(join(dir, "task.json"), context);
    const input = [
      { method: "server/discover" },
      { method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { method: "tools/list" },
      { method: "tools/call", params: { name: "read_task", arguments: {} } },
      { method: "tools/call", params: { name: "read_task", arguments: { path: "../other" } } },
    ]
      .map((x, id) => JSON.stringify({ ...x, id }))
      .join("\n");
    const results = spawnSync(process.execPath, [script], { input, encoding: "utf8" })
      .stdout.trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    expect(results[0].error.code).toBe(-32601);
    expect(results[1].result.serverInfo.name).toBe("meridian");
    expect(results[2].result.tools).toHaveLength(1);
    expect(results[3].result.content[0].text).toBe(context);
    expect(results[4].error).toBeDefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.skipIf(!process.env.MERIDIAN_CODEX_PROBE)(
  "connects real app-server to the scoped tool without a model call",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "meridian-probe-"));
    try {
      expect(
        await codex({ home, signal: AbortSignal.timeout(14000), probe: true, job: { context: "{}", write: false, cwd: home } }),
      ).toBe("ready");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
  16000,
);

it.skipIf(process.platform === "win32")("processes a complete app-server turn with restricted permissions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meridian-turn-"));
  try {
    await writeFile(
      join(dir, "codex"),
      `#!/usr/bin/env node
const out=o=>console.log(JSON.stringify(o));
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {id,params:p}=JSON.parse(line);
 if(id===1) out({id,result:{}});
 if(id===2) out({id,result:{account:{}}});
 if(id===4 && p.approvalPolicy==="never" && p.ephemeral && p.sandbox==="workspace-write") out({id,result:{thread:{id:"one"}}});
 if(id===5) out({id,result:{data:[{name:"meridian",tools:{read_task:{}}}]}});
 if(id===6 && p.threadId==="one" && p.sandboxPolicy.networkAccess===false && p.approvalPolicy==="never"){
   out({id,result:{turn:{id:"turn"}}});
   out({method:"item/completed",params:{threadId:"one",item:{type:"agentMessage",text:"ok"}}});
   out({method:"turn/completed",params:{threadId:"one",turn:{status:"completed"}}});
 }
});
`,
      { mode: 0o700 },
    );
    const { stdout, status } = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import {codex} from "./src/main/codex.ts";
    console.log(await codex({home:process.env.TEST_HOME,job:{cwd:process.env.TEST_HOME,write:true,context:"{}"},signal:AbortSignal.timeout(3000)}))
   `,
      ],
      { encoding: "utf8", timeout: 4000, env: { ...process.env, TEST_HOME: dir, PATH: dir + ":" + process.env.PATH } },
    );
    expect(status).toBe(0);
    expect(stdout.trim()).toBe("ok");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
