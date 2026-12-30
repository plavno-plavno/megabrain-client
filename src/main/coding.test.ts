import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { codingDevice } from "./coding.js";
import { checkout, codex } from "./codex.js";
import { dialog } from "electron";
vi.mock("electron", () => ({
  dialog: { showOpenDialog: async () => ({ filePaths: [process.cwd()] }), showMessageBox: vi.fn() },
  shell: {},
}));
vi.mock("./codex.js", () => ({ checkout: vi.fn(), codex: vi.fn(), repository: async (root: string) => ({ root, head: "commit" }) }));
it("uses a trusted local folder, asks again before execution, and keeps the resulting draft local", async () => {
  const profile = await mkdtemp(join(tmpdir(), "device-"));
  const snapshot = () => ({
    account: { tenant: "tenant", userId: "dev", email: "dev@example.org" },
    state: "signed_in" as const,
    deviceId: "local",
    policy: { allowRoots: true, allowWrite: false, uploadFileTypes: [] },
    ephemeral: false,
  });
  const job = {
    id: "1",
    project: "p",
    thread: "thread",
    owner: "dev",
    revision: 1,
    state: "queued",
    brief: "task",
    discussion: [],
    author: "author",
    space: "s",
  };
  const send = vi.fn(async ({ command: c }) => {
    if (c.action === "register") return { id: "p" };
    if (c.action === "start") {
      job.revision++;
      job.state = "running";
    }
    if (c.action === "finish") {
      job.revision++;
      job.state = "review";
    }
    return { ...job };
  });
  const device = codingDevice({ profile, snapshot, login: () => false, enabled: () => true, send });
  const confirm = vi.mocked(dialog.showMessageBox);
  try {
    confirm.mockResolvedValue({ response: 0, checkboxChecked: false });
    await device.command("s", { action: "register", label: "app" });
    confirm.mockResolvedValueOnce({ response: 1, checkboxChecked: false });
    const run = { action: "run", id: "1", revision: 1, thread: "thread", brief: "forged" };
    expect(await device.command("s", run)).toBe(false);
    expect(checkout).not.toHaveBeenCalled();
    expect(send.mock.calls.some(([x]) => x.command.action === "start")).toBe(false);
    vi.mocked(codex).mockResolvedValueOnce("local summary");
    await device.command("s", run);
    await vi.waitFor(() => expect(job.state).toBe("review"));
    expect(vi.mocked(codex).mock.calls[1]?.[0].job).toMatchObject({
      context: JSON.stringify({ brief: "task", discussion: [] }),
      write: false,
    });
    expect(await device.command("s", { ...run, revision: 3, action: "draft" })).toBe("local summary");
    expect(JSON.stringify(send.mock.calls)).not.toContain("local summary");
  } finally {
    device.stop();
    await rm(profile, { recursive: true, force: true });
  }
});
