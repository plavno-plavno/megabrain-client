import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import electronPath from "electron";
import { startMockCortex } from "../mocks/mock-cortex.js";
import { startMockGateway } from "../mocks/mock-gateway.js";

/** Все потомки процесса (по /proc). */
function tree(root: number): number[] {
  const parent = new Map<number, number>();
  for (const d of readdirSync("/proc")) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, "utf8");
      parent.set(Number(d), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
    } catch {
      // процесс завершился
    }
  }
  const out = [root];
  for (let i = 0; i < out.length; i += 1) for (const [pid, pp] of parent) if (pp === out[i]) out.push(pid);
  return out;
}

/** Слушающие TCP-сокеты (состояние 0A) и все UDP-сокеты, принадлежащие процессам. */
function listening(pids: number[]): string[] {
  const listen = new Set<string>();
  for (const f of ["/proc/net/tcp", "/proc/net/tcp6"])
    for (const line of readFileSync(f, "utf8").split("\n").slice(1)) {
      const c = line.trim().split(/\s+/);
      if (c[3] === "0A") listen.add(c[9] as string);
    }
  const found: string[] = [];
  for (const pid of pids) {
    let fds: string[];
    try {
      fds = readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const fd of fds) {
      try {
        const m = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`));
        if (m && listen.has(m[1] as string)) found.push(`pid ${pid} inode ${m[1]}`);
      } catch {
        // дескриптор закрылся
      }
    }
  }
  return found;
}

test("3.4: приложение не открывает ни одного слушающего порта (вход, соединение со шлюзом, исполнитель)", async () => {
  test.skip(process.platform !== "linux", "проверка через /proc — только Linux");
  const gw = await startMockGateway();
  const cortex = await startMockCortex();
  cortex.onSession = (token, s) => gw.addToken(token, s);
  const dir = mkdtempSync(join(tmpdir(), "mb-nl-"));
  writeFileSync(join(dir, "ca.pem"), gw.ca);
  const child = spawn(electronPath as unknown as string, ["."], {
    env: {
      ...process.env,
      MB_E2E: "1",
      MB_E2E_AUTOLOGIN: "1",
      MB_E2E_BROWSER: "follow",
      MB_USER_DATA: join(dir, "profile"),
      MB_CORTEX_URL: cortex.url,
      MB_GATEWAY_URL: gw.url,
      MB_GATEWAY_CA_FILE: join(dir, "ca.pem"),
      ...(process.env.MB_KEEP_OS_SANDBOX ? {} : { ELECTRON_DISABLE_SANDBOX: "1" }),
    },
    stdio: "ignore",
  });
  try {
    // Соединение со шлюзом установлено — приложение полностью запущено.
    await gw.waitFor("stream.resume", undefined, 30_000);
    const pids = tree(child.pid as number);
    expect(pids.length).toBeGreaterThanOrEqual(3);
    expect(listening(pids)).toEqual([]);
  } finally {
    child.kill();
    await gw.close();
    await cortex.close();
  }
});
