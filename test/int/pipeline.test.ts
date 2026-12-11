import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { DeviceCall, DeviceResult } from "@megabrain/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { abortTool, runTool } from "../../src/executor/run.js";
import { memoryOpLog, type OpLog } from "../../src/main/device/oplog.js";
import { DevicePipeline, type Executor, type UploadConsent } from "../../src/main/device/pipeline.js";
import type { ExecutorResponse } from "../../src/shared/executor-protocol.js";
import { writeDocs } from "../fixtures/docs.js";
import { makeTree, type Tree } from "../fixtures/tree.js";

const until = async (f: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((r) => setTimeout(r, 5));
  }
};

let storage: Server;
let storageUrl: string;
let uploads: Buffer[];
let onChunk: ((n: number) => void) | undefined;
let destroy = false;

beforeAll(async () => {
  storage = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      if (destroy) return req.socket.destroy();
      chunks.push(c);
      onChunk?.(chunks.length);
    });
    req.on("end", () => {
      uploads.push(Buffer.concat(chunks));
      res.writeHead(200).end();
    });
  });
  await new Promise<void>((r) => storage.listen(0, "127.0.0.1", r));
  storageUrl = `http://127.0.0.1:${(storage.address() as AddressInfo).port}/put`;
});
afterAll(() => new Promise<void>((r) => storage.close(() => r())));

describe("конвейер device.call", () => {
  let t: Tree;
  let log: OpLog;
  let execCalls: string[];
  let aborts: string[];
  let consents: UploadConsent[];
  let consentAnswer: boolean | "hang";
  let enabled: boolean;
  let sent: DeviceResult[];
  let p: DevicePipeline;

  const realExecutor: Executor = {
    request: (m) => {
      execCalls.push(m.id);
      return runTool(m);
    },
    abort: (id) => {
      aborts.push(id);
      abortTool(id);
    },
  };

  const make = (ex: Executor = realExecutor) =>
    new DevicePipeline({
      executor: ex,
      log,
      roots: () => [
        { id: "r1", name: "Документы", path: t.docs },
        { id: "r2", name: "Проекты", path: t.other },
      ],
      enabled: () => enabled,
      uploadFileTypes: () => ["pdf", "docx", "xlsx", "txt"],
      confirmUpload: async (c, signal) => {
        consents.push(c);
        if (consentAnswer === "hang") return new Promise<boolean>((_, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))));
        return consentAnswer;
      },
      deny: { platform: process.platform, home: t.home },
    });

  beforeEach(async () => {
    t = makeTree();
    await writeDocs(t.docs);
    log = memoryOpLog();
    execCalls = [];
    aborts = [];
    consents = [];
    consentAnswer = true;
    enabled = true;
    sent = [];
    uploads = [];
    onChunk = undefined;
    destroy = false;
    p = make();
  });

  const call = (callId: string, tool: DeviceCall["tool"], args: Record<string, unknown>, deadlineMs = 20_000): DeviceCall => ({
    type: "device.call",
    callId,
    tool,
    args,
    deadline: new Date(Date.now() + deadlineMs).toISOString(),
  });
  const send = (m: DeviceResult) => {
    sent.push(m);
    return true;
  };
  const resultOf = async (c: DeviceCall, pl = p) => {
    pl.handle(c, send);
    await until(() => sent.some((s) => s.callId === c.callId));
    return sent.filter((s) => s.callId === c.callId).at(-1) as DeviceResult;
  };
  const errCode = (r: DeviceResult) => (r.ok ? "ok" : r.error.code);
  const upload = (path: string, extra: Record<string, unknown> = {}) => ({
    root: "r1",
    path,
    uploadUrl: storageUrl,
    targetPath: `inbox/${path}`,
    maxBytes: 10_000_000,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...extra,
  });

  it("local-fs-tools: Успешный вызов — проходит проходит все шаги и возвращает результат исполнителя", async () => {
    const r = await resultOf(call("c1", "fs.stat", { root: "r1", path: "readme.txt" }));
    expect(r).toMatchObject({ ok: true, result: { kind: "file", path: "readme.txt" } });
  });

  it("local-fs-tools: Некорректные аргументы — отказ на каждом шаге — до исполнителя", async () => {
    expect(errCode(await resultOf(call("a1", "fs.read", { root: "r1" })))).toBe("failed"); // schema
    expect(errCode(await resultOf(call("a2", "fs.read", { root: "r1", path: "../Закрытое/secret.txt" })))).toBe("outside_roots");
    expect(errCode(await resultOf(call("a3", "fs.read", { root: "r1", path: ".ssh/id_rsa" })))).toBe("denied_by_policy");
    expect(errCode(await resultOf(call("a4", "fs.read", { root: "r1", path: "readme.txt" }, -1000)))).toBe("timeout");
    enabled = false;
    expect(errCode(await resultOf(call("a5", "fs.read", { root: "r1", path: "readme.txt" })))).toBe("unsupported"); // no tools are advertised without folders
    expect(execCalls).toEqual([]);
  });

  it("local-fs-tools: Повтор после разрыва связи — повтор завершённого callId — тот же результат без второго исполнения", async () => {
    const first = await resultOf(call("d1", "fs.read", { root: "r1", path: "readme.txt" }));
    p.handle(call("d1", "fs.read", { root: "r1", path: "readme.txt" }), send);
    await until(() => sent.length === 2);
    expect(sent[1]).toEqual(first);
    expect(execCalls).toEqual(["d1"]);
  });

  it("8.2: повтор идущего вызова — один запуск, ответ на оба", async () => {
    let release!: () => void;
    const slow: Executor = { request: (m) => new Promise<ExecutorResponse>((r) => (release = () => void runTool(m).then(r))).finally(() => execCalls.push(m.id)), abort: () => {} };
    const pl = make(slow);
    pl.handle(call("d2", "fs.stat", { root: "r1", path: "readme.txt" }), send);
    pl.handle(call("d2", "fs.stat", { root: "r1", path: "readme.txt" }), send);
    await until(() => release !== undefined);
    release();
    await until(() => sent.length === 2);
    expect(sent[0]).toEqual(sent[1]);
    expect(execCalls).toEqual(["d2"]);
  });

  it("local-fs-tools: Чтение с зависшего сетевого диска — зависшая операция — ошибка таймаута и прерывание в исполнителе", async () => {
    const hang: Executor = { request: () => new Promise(() => {}), abort: (id) => void aborts.push(id) };
    const r = await resultOf(call("h1", "fs.stat", { root: "r1", path: "readme.txt" }, 150), make(hang));
    expect(errCode(r)).toBe("timeout");
    expect(aborts).toEqual(["h1"]);
  });

  it("local-fs-tools: Чтение диапазона — путь и хэш в результате, текст — ровно запрошенный диапазон", async () => {
    const r = await resultOf(call("r1", "fs.read", { root: "r1", path: "Договоры/Договор-Ромашка.txt", offset: 0, length: 7 }));
    const res = (r as Extract<DeviceResult, { ok: true }>).result as { text: string; path: string; sha256: string };
    expect(res.text).toBe("Договор");
    expect(res.path).toBe("Договоры/Договор-Ромашка.txt");
    expect(res.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(r)).not.toContain("Ромашка»");
  });

  it("local-access-security: Запись в журнал приложения; local-access-security: Отклонённый вызов — журнал — время, инструмент, путь, итог, причина, длительность; без содержимого", async () => {
    await resultOf(call("l1", "fs.read", { root: "r1", path: "readme.txt" }));
    await resultOf(call("l2", "fs.read", { root: "r1", path: ".env" }));
    const [deny, ok] = log.list();
    expect(ok).toMatchObject({ callId: "l1", tool: "fs.read", root: "r1", path: "readme.txt", outcome: "ok" });
    expect(deny).toMatchObject({ callId: "l2", outcome: "error", code: "denied_by_policy" });
    expect(typeof ok?.durationMs).toBe("number");
    expect(JSON.stringify(log.list())).not.toContain("Привет");
  });

  it("local-access-security: Вызов вне сессии — выход или отзыв сессии прерывает идущий вызов, новые не исполняются", async () => {
    consentAnswer = "hang";
    p.handle(call("x1", "fs.upload", upload("contract.pdf")), send);
    await until(() => consents.length === 1);
    p.abortAll("signed out");
    await until(() => sent.length === 1);
    expect(errCode(sent[0] as DeviceResult)).toBe("failed");
    expect(errCode(await resultOf(call("x2", "fs.stat", { root: "r1", path: "readme.txt" })))).toBe("denied_by_policy");
    expect(uploads).toEqual([]);
  });

  it("device-policy: Пользователь отказал — согласие до открытия файла — полный путь, размер, назначение; отказ — denied_by_user, ничего не передано", async () => {
    consentAnswer = false;
    const r = await resultOf(call("u1", "fs.upload", upload("contract.pdf")));
    expect(errCode(r)).toBe("denied_by_user");
    expect(consents[0]).toEqual({
      callId: "u1",
      rootName: "Документы",
      absPath: join(t.docs, "contract.pdf"),
      size: readFileSync(join(t.docs, "contract.pdf")).length,
      target: "inbox/contract.pdf",
    });
    expect(execCalls).toEqual([]);
    expect(uploads).toEqual([]);
  });

  it("local-fs-tools: Отправка согласована; device-policy: Разрешённый тип; device-policy: Запрещённое расширение; device-policy: Расширение не соответствует содержимому — после согласия — сигнатура, потоковая отправка; тип вне политики — без вопроса пользователю", async () => {
    const ok = await resultOf(call("u2", "fs.upload", upload("contract.pdf")));
    expect(ok).toMatchObject({ ok: true, result: { size: readFileSync(join(t.docs, "contract.pdf")).length } });
    expect(Object.keys((ok as { result: object }).result).sort()).toEqual(["sha256", "size"]); // without link or server confirmation
    writeFileSync(join(t.docs, "run.exe"), "MZ");
    expect(errCode(await resultOf(call("u3", "fs.upload", upload("run.exe"))))).toBe("denied_by_policy");
    expect(consents.map((c) => c.callId)).toEqual(["u2"]);
    expect(errCode(await resultOf(call("u4", "fs.upload", upload("invoice.pdf"))))).toBe("denied_by_policy"); // signature after consent
    expect(uploads).toHaveLength(1);
  });

  it("local-fs-tools: Повтор отправки файла — повтор по callId после потери ответа — файл не отправляется второй раз", async () => {
    await resultOf(call("u5", "fs.upload", upload("contract.pdf")));
    p.handle(call("u5", "fs.upload", upload("contract.pdf")), send);
    await until(() => sent.length === 2);
    expect(uploads).toHaveLength(1);
    expect(consents).toHaveLength(1);
  });

  it("local-fs-tools: Загрузка оборвалась — обрыв загрузки — ошибка", async () => {
    destroy = true;
    expect(errCode(await resultOf(call("u6", "fs.upload", upload("contract.pdf"))))).toBe("failed");
  });

  it("local-fs-tools: Файл изменился во время отправки — файл изменился во время отправки — ошибка", async () => {
    writeFileSync(join(t.docs, "big.txt"), "x".repeat(2 * 1024 * 1024));
    onChunk = (n) => {
      if (n === 1) appendFileSync(join(t.docs, "big.txt"), "изменение");
    };
    expect(errCode(await resultOf(call("u7", "fs.upload", upload("big.txt"))))).toBe("failed");
  });

  it("local-fs-tools: Запрошена запись на диск; device-policy: Запись разрешена политикой — «инструмент не поддерживается», файлы не меняются", async () => {
    const before = readFileSync(join(t.docs, "readme.txt"), "utf8");
    const r = await resultOf(call("w1", "fs.write" as DeviceCall["tool"], { root: "r1", path: "readme.txt", text: "x" }));
    expect(errCode(r)).toBe("unsupported");
    expect(readFileSync(join(t.docs, "readme.txt"), "utf8")).toBe(before);
    expect(execCalls).toEqual([]);
  });

  it("local-fs-tools: Ошибка исполнения — файла нет: код ошибки без содержимого", async () => {
    const r = await resultOf(call("e1", "fs.read", { root: "r1", path: "нет-такого.txt" }));
    expect(r).toEqual({ type: "device.result", callId: "e1", ok: false, error: { code: "not_found", message: expect.any(String) } });
  });

  it("workspace-roots: Сервер просит доступ к новой папке — ошибка, список папок не меняется", async () => {
    const r = await resultOf(call("n1", "fs.list", { root: "нет-такой", path: "" }));
    expect(errCode(r)).toBe("outside_roots");
    const r2 = await resultOf(call("n2", "fs.list", { root: "r1", path: t.outside }));
    expect(errCode(r2)).toBe("outside_roots");
  });

  it("local-access-security: Отправка запрещённого файла — ошибка без окна согласования", async () => {
    expect(errCode(await resultOf(call("s1", "fs.upload", upload(".ssh/id_rsa"))))).toBe("denied_by_policy");
    expect(consents).toEqual([]);
    expect(uploads).toEqual([]);
  });

  it("workspace-roots: Отключён сетевой диск — fs.list к недоступной папке: «папка недоступна»", async () => {
    const pl = new DevicePipeline({
      executor: realExecutor,
      log,
      roots: () => [{ id: "r1", name: "Документы", path: t.docs }],
      unavailableRoot: (id) => id === "net",
      enabled: () => true,
      uploadFileTypes: () => [],
      confirmUpload: async () => false,
      deny: { platform: process.platform, home: t.home },
    });
    const r = await resultOf(call("o1", "fs.list", { root: "net", path: "" }), pl);
    expect(r).toMatchObject({ ok: false, error: { code: "not_found", message: "the opened folder is not available" } });
  });

  it("local-access-security: Истёк срок хранения результата — сохранённый результат удалён, повтор исполняется заново", async () => {
    let now = Date.now();
    const pl = new DevicePipeline({
      executor: realExecutor,
      log,
      roots: () => [{ id: "r1", name: "Документы", path: t.docs }],
      enabled: () => true,
      uploadFileTypes: () => [],
      confirmUpload: async () => false,
      deny: { platform: process.platform, home: t.home },
      now: () => now,
    });
    await resultOf(call("k1", "fs.stat", { root: "r1", path: "readme.txt" }), pl);
    now += 121_000;
    // Pipeline clock advanced — call deadlines are measured against it.
    pl.handle(call("k2", "fs.stat", { root: "r1", path: "readme.txt" }, 200_000), send); // any call triggers cleanup
    await until(() => sent.some((x) => x.callId === "k2"));
    pl.handle(call("k1", "fs.stat", { root: "r1", path: "readme.txt" }, 200_000), send);
    await until(() => execCalls.filter((x) => x === "k1").length === 2);
  });
});
