import type { MegabrainApi } from "./api";

type Preview = {
  id: string;
  started: number;
  card: ReturnType<MegabrainApi["getSpace"]>;
  threads: ReturnType<MegabrainApi["listThreads"]>;
};

// Owned by one signed-in App and replaced on account, connection or membership changes.
// Keep at most one short-lived pair of reads. Never subscribe or mark as read on hover.
export class SpaceStartup {
  private preview?: Preview;
  private readonly recent = new Map<string, string>();

  remember(space: string, thread: string | null) {
    this.recent.delete(space);
    if (thread) this.recent.set(space, thread);
    if (this.recent.size > 10) this.recent.delete(this.recent.keys().next().value!);
  }

  hint(space: string) {
    return this.recent.get(space);
  }

  prime(client: MegabrainApi, id: string) {
    if (this.preview?.id === id && performance.now() - this.preview.started < 2000) return;
    const pending = this.preview = { id, started: performance.now(), card: client.getSpace(id), threads: client.listThreads(id) };
    const discard = () => { if (this.preview === pending) this.preview = undefined; };
    void Promise.all([pending.card, pending.threads]).then(([card, threads]) => {
      if (!card?.ok || !threads?.ok) discard();
    }, discard);
    setTimeout(discard, 2000);
  }

  take(id: string) {
    const pending = this.preview;
    if (pending?.id !== id) return;
    this.preview = undefined;
    if (performance.now() - pending.started < 2000) return pending;
  }
}
