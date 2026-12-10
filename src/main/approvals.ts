/**
 * Очередь окна согласования (задачи 5.1–5.3, 9.2): запросы сервера (`approval.request`) и согласие на отправку
 * файла (`fs.upload`). Окно показывает первый запрос очереди; содержимое формирует main из фактических аргументов.
 */
import type { ApprovalView } from "../shared/ui.js";
import type { Approval } from "../shared/dialog.js";
import type { UploadConsent } from "./device/pipeline.js";

type Item = { readonly view: ApprovalView; readonly decide: (approve: boolean) => boolean; readonly dismiss?: () => void };

export interface ApprovalWindow {
  /** Показать окно (или обновить содержимое открытого). */
  show(): void;
  /** Закрыть окно. */
  close(): void;
}

export const formatArgs = (args: unknown): string => JSON.stringify(args, null, 2);

export class ApprovalQueue {
  private readonly items: Item[] = [];

  constructor(
    private readonly win: ApprovalWindow,
    private readonly sendDecision: (requestId: string, decision: "approve" | "reject") => boolean,
    private readonly opts?: {
      resolveSpace?: (a: Approval) => { spaceName?: string; threadName?: string };
      canDecide?: (a: Approval) => boolean;
    },
  ) {}

  current(): ApprovalView | null {
    return this.items[0]?.view ?? null;
  }

  get size(): number {
    return this.items.length;
  }

  /** Запрос сервера: окно открывается сразу. */
  addServer(a: Approval): void {
    if (this.opts?.canDecide && !this.opts.canDecide(a)) return;
    if (this.items.some((i) => i.view.requestId === a.requestId)) return;
    const resolved = a.spaceId ? this.opts?.resolveSpace?.(a) : undefined;
    const spaceName = resolved?.spaceName ?? a.spaceTitle ?? a.spaceId;
    const threadName = resolved?.threadName ?? a.threadTitle ?? a.threadId;
    const view: ApprovalView = {
      kind: "server",
      requestId: a.requestId,
      tool: a.tool,
      args: formatArgs(a.args),
      scope: a.scope,
      runId: a.runId,
      ...(a.agent ? { agent: `${a.agent.id} v${a.agent.version}` } : {}),
      ...(a.spaceId ? { spaceId: a.spaceId } : {}),
      ...(a.threadId ? { threadId: a.threadId } : {}),
      ...(spaceName ? { spaceName } : {}),
      ...(threadName ? { threadName } : {}),
      ...(a.initiatedBy ? { initiatedBy: a.initiatedBy } : {}),
    };
    this.items.push({
      view,
      decide: (ok) => {
        if (this.opts?.canDecide && !this.opts.canDecide(a)) return false;
        return this.sendDecision(a.requestId, ok ? "approve" : "reject");
      },
    });
    this.win.show();
  }

  /** Согласие на отправку файла: до открытия файла; закрытое окно — отказ. */
  askUpload(c: UploadConsent, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const requestId = `upload:${c.callId}`;
      const finish = (ok: boolean) => {
        this.remove(requestId);
        resolve(ok);
        return true;
      };
      this.items.push({
        view: { kind: "upload", requestId, rootName: c.rootName, absPath: c.absPath, size: c.size, target: c.target },
        decide: finish,
        dismiss: () => finish(false),
      });
      signal.addEventListener(
        "abort",
        () => {
          this.remove(requestId);
          reject(new Error("aborted"));
        },
        { once: true },
      );
      this.win.show();
    });
  }

  /** Решение пользователя по текущему запросу. Повторное решение по тому же запросу не отправляется. */
  decide(decision: "approve" | "reject"): boolean {
    const item = this.items[0];
    if (!item) return false;
    const ok = item.decide(decision === "approve");
    if (item.view.kind === "server") this.remove(item.view.requestId);
    return ok;
  }

  /** Окно закрыто пользователем без решения: запрос сервера остаётся ожидающим, согласие на отправку — отказ. */
  windowClosed(): void {
    for (const i of [...this.items]) if (i.dismiss) i.dismiss();
    // Запросы сервера остаются в очереди ленты (их можно открыть снова из диалога), окно скрыто.
    this.items.splice(0, this.items.length, ...this.items.filter((i) => i.view.kind === "upload"));
  }

  /** Повторно открыть ожидающий запрос сервера из ленты. */
  reopen(a: Approval): void {
    if (this.opts?.canDecide && !this.opts.canDecide(a)) return;
    this.addServer(a);
    this.win.show();
  }

  /** Запрос снят (решён на другом устройстве, отменён, истёк). */
  remove(requestId: string): void {
    const i = this.items.findIndex((x) => x.view.requestId === requestId);
    if (i !== -1) this.items.splice(i, 1);
    if (this.items.length === 0) this.win.close();
    else this.win.show();
  }

  clear(): void {
    for (const i of [...this.items]) i.dismiss?.();
    this.items.length = 0;
    this.win.close();
  }
}
