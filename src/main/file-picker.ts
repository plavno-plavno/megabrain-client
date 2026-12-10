import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface PickFilesOptions {
  readonly title: string;
  readonly platform?: NodeJS.Platform;
  readonly e2e?: boolean;
  readonly electronPick: () => Promise<string[]>;
  readonly runZenity?: (args: string[]) => Promise<string>;
  readonly log?: (msg: string) => void;
}

const DISPLAY_ERR = /cannot open display|failed to open display|no display/i;

async function defaultRunZenity(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("zenity", args, {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

/**
 * Выбор файлов: на Linux (вне E2E) использует нативный GTK4-диалог `zenity`, так как Electron `dialog.showOpenDialog`
 * может возвращать пустой список при отключённом XDG-портале GNOME; при отсутствии `zenity` падает обратно на Electron.
 */
export async function pickFilesWithFallback(opts: PickFilesOptions): Promise<string[]> {
  const platform = opts.platform ?? process.platform;
  if (platform === "linux" && !opts.e2e) {
    const args = ["--file-selection", "--multiple", "--separator=\n", `--title=${opts.title}`];
    const run = opts.runZenity ?? defaultRunZenity;
    try {
      const stdout = await run(args);
      const clean = stdout.replace(/\r?\n$/, "");
      const paths = clean.length === 0 ? [] : clean.split("\n").filter((p) => p.length > 0);
      opts.log?.(`[attach] pickFiles backend=zenity count=${paths.length}`);
      return paths;
    } catch (err: unknown) {
      const e = (err ?? {}) as { code?: string | number; stderr?: unknown; message?: string };
      const stderr = typeof e.stderr === "string" ? e.stderr : "";
      if ((e.code === 1 || e.code === 5) && !DISPLAY_ERR.test(stderr)) {
        opts.log?.("[attach] pickFiles backend=zenity canceled=true count=0");
        return [];
      }
      const reason = e.code ?? e.message ?? "unknown";
      opts.log?.(`[attach] pickFiles backend=zenity fallback=electron reason=${String(reason)}`);
    }
  }
  const paths = await opts.electronPick();
  opts.log?.(`[attach] pickFiles backend=electron count=${paths.length}`);
  return paths;
}
