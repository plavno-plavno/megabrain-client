import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { readFileSync } from "node:fs";

// Keep arguments separate from the program. The old process owns the profile lock
// until it exits, including the final cursor flush. Never start on a cancelled handoff.
const handoff = `
parent=$1
shift
test -f "$1" && test -x "$1" || exit 1
printf R
IFS= read -r reply && test "$reply" = restart || exit 1
printf A
exec </dev/null >/dev/null
n=0
while kill -0 "$parent" 2>/dev/null; do
  n=$((n+1))
  test "$n" -le 300 || exit 1
  /bin/sleep 0.1
done
exec "$@"
`;

function needsScope() {
  // A user service normally kills all remaining children when its main process exits.
  try {
    return /\/user@\d+\.service\/.*\.service$/m.test(readFileSync("/proc/self/cgroup", "utf8"));
  } catch {
    return Boolean(process.env.INVOCATION_ID);
  }
}

export function restartArgs(argv: readonly string[]) {
  // Never replay a login callback or debugging switches on the next launch.
  return argv.filter(
    (arg) =>
      /^--(?:lang|ozone-platform|ozone-platform-hint|gtk-version|force-device-scale-factor)=[a-zA-Z0-9_.-]+$/.test(arg) ||
      arg === "--disable-gpu" ||
      arg === "--disable-gpu-compositing",
  );
}

export function prepareLinuxRestart(executable: string, args: string[], confirm: () => boolean, scoped = needsScope(), parent = process.pid): Promise<boolean> {
  if (!isAbsolute(executable)) return Promise.reject(Error("Invalid restart path"));
  const command = ["/bin/sh", "-c", handoff, "meridian-restart", String(parent), executable, ...args];
  const child = spawn(scoped ? "/usr/bin/systemd-run" : "/bin/sh", scoped ? ["--user", "--scope", "--quiet", "--", ...command] : command.slice(1), {
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
    cwd: "/",
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(fail, 5000);
    function fail() {
      clearTimeout(timer);
      child.stdin.destroy();
      child.stdout.destroy();
      reject(Error("Restart helper unavailable"));
    }
    child.once("error", fail);
    child.once("exit", fail);
    child.stdin.once("error", fail);
    child.stdout.once("error", fail);
    child.stdout.once("data", (data) => {
      if (data.toString() !== "R") return fail();
      let approved: boolean;
      try {
        approved = confirm();
      } catch {
        return fail();
      }
      if (!approved) {
        clearTimeout(timer);
        child.stdin.end();
        resolve(false);
        return;
      }
      child.stdout.once("data", (ack) => {
        if (ack.toString() !== "A") return fail();
        clearTimeout(timer);
        child.stdout.destroy();
        child.unref();
        resolve(true);
      });
      child.stdin.end("restart\n");
    });
  });
}
