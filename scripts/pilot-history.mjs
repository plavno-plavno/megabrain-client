// Run from the client root with Node 24. No user sessions or real data are used.
import { Buffer } from "node:buffer";
import { setTimeout, clearTimeout } from "node:timers";
import { performance } from "node:perf_hooks";
import { build } from "esbuild";
import { WebSocketServer } from "ws";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const dir = await mkdtemp(join(tmpdir(), "meridian-history-"));
const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
const listening = once(wss, "listening");
const message = (i) => ({
  type: "thread.message",
  messageId: "m-" + i,
  seq: i,
  ts: new Date(1700000000000 + i).toISOString(),
  text: "Пример сообщения ".repeat(7),
  cursor: 1700000000000 + i + "-0",
  spaceId: "spc_test",
  threadId: "thr_test",
  author: { kind: "user", id: "user:1", name: "Test" },
});
const rows = Array.from({ length: 1000 }, (_, i) => message(i + 1));

function frames(size, pageSize) {
  const messages = rows.slice(0, size);
  if (!pageSize) return messages.map((m) => JSON.stringify(m));
  const { spaceId, threadId, cursor } = messages.at(-1);
  return [
    JSON.stringify({
      type: "stream.snapshot",
      spaceId,
      threadId,
      cursor,
      pendingApprovals: [],
      tasks: [],
      messages: messages.slice(-pageSize).map(({ messageId: id, author, text, seq, ts }) => ({ id, role: "user", author, text, seq, ts })),
    }),
  ];
}

try {
  await listening;
  const bundle = join(dir, "pilot.cjs");
  await build({
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: bundle,
    stdin: {
      resolveDir: resolve("src"),
      contents: ["main/gateway/connection", "main/gateway/cursor-store", "shared/dialog"].map((file) => 'export * from "./' + file + '.ts";').join("\n"),
    },
  });
  const { GatewayConnection, applyDialogEvent, emptyDialog, fileMultiCursorStore, memoryMultiCursorStore } = createRequire(import.meta.url)(bundle);

  async function sample(kind, size) {
    const pageSize = kind === "tail" ? 50 : kind === "snapshot" ? size : 0;
    const data = frames(size, pageSize);
    let main = emptyDialog(),
      renderer = emptyDialog(),
      writes = 0;
    const cursor =
      kind === "memory"
        ? memoryMultiCursorStore()
        : fileMultiCursorStore(join(dir, "cursor"), {
            io: {
              writeFile: (...args) => {
                writes++;
                return writeFile(...args);
              },
            },
          });
    const done = Promise.withResolvers();
    const client = new GatewayConnection({
      url: "ws://127.0.0.1:" + wss.address().port,
      token: () => "test",
      hello: () => ({ type: "client.hello" }),
      cursor,
      onMessage: (e) => {
        main = applyDialogEvent(main, e);
        renderer = applyDialogEvent(renderer, e);
        if (renderer.items.at(-1)?.id === "m-" + size) done.resolve();
      },
    });
    const connected = once(wss, "connection");
    client.start();
    const [socket] = await connected;
    await once(socket, "message");
    const timer = setTimeout(() => done.reject(new Error("History timeout")), 10000);
    try {
      const start = performance.now();
      for (const frame of data) socket.send(frame);
      await done.promise;
      await client.flushCursors();
      const elapsed = performance.now() - start;
      assert.equal(main.items.length, pageSize || size);
      assert.deepEqual(
        renderer.items.map((m) => m.id),
        rows.slice(size - (pageSize || size), size).map((m) => m.messageId),
      );
      return { elapsed, writes, bytes: data.reduce((n, s) => n + Buffer.byteLength(s), 0) };
    } finally {
      clearTimeout(timer);
      client.stop();
      socket.terminate();
    }
  }
  for (const size of [105, 1000]) {
    for (const kind of ["memory", "file", "snapshot", "tail"]) {
      await sample(kind, size);
      const samples = [];
      for (let i = 0; i < 7; i++) samples.push(await sample(kind, size));
      const times = samples.map((s) => s.elapsed).sort((a, b) => a - b);
      console.log(size, kind, "p50", times[3].toFixed(2), "ms", samples[0].writes, "writes", samples[0].bytes, "bytes");
    }
  }
} finally {
  for (const socket of wss.clients) socket.terminate();
  wss.close();
  await rm(dir, { recursive: true, force: true });
}
