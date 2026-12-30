import { dialog, shell } from "electron";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { rootOpenCheck } from "../shared/fs/deny-list.js";
import type { CodingProject, CodingTask } from "../shared/coding.js";
import type { SessionSnapshot } from "./session/session-manager.js";
import { tr } from "./i18n.js";
import { checkout, codex, repository } from "./codex.js";

type Command = Record<string, unknown>;
type Options = {
  profile: string;
  snapshot: () => SessionSnapshot;
  send: (input: { command: Command; space: string }) => Promise<unknown>;
  login: (url: string) => boolean;
  enabled: () => boolean;
};
const hash = (...ids: string[]) => createHash("sha256").update(JSON.stringify(ids)).digest("hex");
async function consent(message: string, detail: string) {
  const r = await dialog.showMessageBox({
    type: "warning",
    message,
    detail,
    buttons: [tr("Продолжить"), tr("Отмена")],
    cancelId: 1,
    defaultId: 1,
  });
  return r.response === 0;
}
async function trusted(path: string) {
  const root = await realpath(path);
  const policy = rootOpenCheck(root, { platform: process.platform, home: homedir() });
  if (!policy.allowed || policy.warnHome || root !== path) throw Error("folder");
  return repository(root);
}

export function codingDevice(opts: Options) {
  let running: AbortController | undefined;
  return {
    stop: () => running?.abort(),
    async command(space: string | undefined, c: Command) {
      const s = opts.snapshot();
      if (!space || !s.account || !s.deviceId || running) throw Error("unavailable");
      const { userId, tenant } = s.account;
      const base = join(opts.profile, "coding", hash(tenant, userId, s.deviceId));
      const home = join(base, "codex");
      const binding = (id: string) => join(base, hash(space, id) + ".json");
      const write = s.policy?.allowWrite === true;
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60 * 1000)]);
      const check = () => {
        const current = opts.snapshot();
        if (
          !opts.enabled() ||
          !current.policy?.allowRoots ||
          (write && !current.policy.allowWrite) ||
          current.deviceId !== s.deviceId ||
          current.account?.userId !== userId ||
          current.account.tenant !== tenant
        )
          throw Error("unavailable");
      };
      const send = async <T>(action: string, body: Command): Promise<T> => {
        check();
        const data = await opts.send({ command: { ...body, op: "coding", action }, space });
        check();
        return data as T;
      };
      check();
      await mkdir(base, { recursive: true, mode: 0o700 });
      if (c.action === "register") {
        if (typeof c.label !== "string" || !c.label.trim() || c.label.length > 60) throw Error("label");
        const dir = (await dialog.showOpenDialog({ properties: ["openDirectory"] })).filePaths[0];
        if (!dir) return false;
        const { root } = await trusted(await realpath(dir));
        if (
          !(await consent(
            tr("Подключить проект к Codex?"),
            [space, c.label, root, tr("Участники увидят имя проекта. Для запуска потребуется ваше согласие.")].join("\n"),
          ))
        )
          return false;
        if (running) throw Error("busy");
        running = controller;
        try {
          check();
          await codex({ home, login: opts.login, signal: AbortSignal.any([signal, AbortSignal.timeout(240000)]) });
          const project = await send<CodingProject>("register", { provider: "codex", label: c.label });
          try {
            await writeFile(binding(project.id), JSON.stringify({ root }), { mode: 0o600, flag: "wx" });
          } catch (e) {
            await send("remove", { project: project.id });
            throw e;
          }
          return true;
        } finally {
          running = undefined;
        }
      }
      const ref = { id: c.id, revision: c.revision, thread: c.thread };
      const task = await send<CodingTask>("check", ref);
      const work = join(base, hash(task.id));
      const draft = work + ".txt";
      if (c.action === "draft" && task.state === "review") {
        const text = await readFile(draft, "utf8");
        check();
        return text;
      }
      if (c.action === "reveal" && ["review", "published", "failed"].includes(task.state)) {
        shell.showItemInFolder(work);
        return true;
      }
      if (c.action !== "run" || task.state !== "queued") throw Error("state");
      const { root, head } = await trusted(JSON.parse(await readFile(binding(task.project), "utf8")).root);
      const context = JSON.stringify({ brief: task.brief, discussion: task.discussion });
      const detail = [
        task.sender + " (" + task.author + ")",
        task.space + " / " + task.thread,
        task.label,
        root,
        head,
        write ? tr("Изменения в отдельной копии") : tr("Только чтение"),
        tr("Codex получит задачу и сможет читать код. Проверьте источник и текст."),
        "",
        task.brief,
        ...task.discussion,
      ].join("\n");
      if (!(await consent(tr("Запустить Codex?"), detail))) return false;
      if (running) throw Error("busy");
      running = controller;
      try {
        const started = await send<CodingTask>("start", ref);
        const active = { ...ref, revision: started.revision };
        const heartbeat = setInterval(() => {
          void send("check", active).catch(() => controller.abort());
        }, 10000);
        void (async () => {
          let success = false;
          try {
            await checkout(root, head, work);
            await send("check", active);
            const result = await codex({ home, signal, job: { context, write, cwd: work } });
            await writeFile(draft, result, { mode: 0o600, flag: "wx" });
            success = true;
          } finally {
            clearInterval(heartbeat);
            try {
              await send("finish", { ...active, success });
            } finally {
              running = undefined;
            }
          }
        })().catch(() => {
          /* Raw process failures and paths stay off the gateway. */
        });
        return true;
      } catch (e) {
        running = undefined;
        throw e;
      }
    },
  };
}
