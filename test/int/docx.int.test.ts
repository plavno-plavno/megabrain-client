import { tmpdir } from "node:os";
import { PROTOCOL_VERSION } from "@megabrain/contracts";
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runTool } from "../../src/executor/run.js";
import { GatewayConnection } from "../../src/main/gateway/connection.js";
import { memoryCursorStore } from "../../src/main/gateway/cursor-store.js";
import { SpaceActions } from "../../src/main/space-actions.js";
import { SpaceFiles } from "../../src/main/space-files.js";
import { compileDocx, createBlueprintFromTemplate, parseDocx } from "../../src/shared/docx-kit/index.js";
import { startMockGateway, type MockGateway } from "../mocks/mock-gateway.js";

const until = async (f: () => boolean, ms = 4000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timeout waiting for condition");
    await new Promise((r) => setTimeout(r, 15));
  }
};

describe("Интеграция: DOCX чтение, запись, создание, конфликты и безопасность поверх GatewayConnection (2.2)", () => {
  let gw: MockGateway;
  let conn: GatewayConnection;
  let sf: SpaceFiles;
  let actions: SpaceActions;

  beforeEach(async () => {
    gw = await startMockGateway();
    await gw.configureFiles({ enabled: true, readonlySpaceIds: ["spc_viewer"] });
    gw.addToken("tok-docx", { userId: "user:42", deviceId: "dev-1" });

    let online = false;
    sf = new SpaceFiles({
      send: (m) => conn.sendRaw(m),
      executor: { request: (m) => runTool({ ...m, id: "e1" }) },
      uploadFileTypes: () => undefined,
    });
    conn = new GatewayConnection({
      url: gw.url,
      ca: gw.ca,
      token: () => "tok-docx",
      hello: () => ({ type: "client.hello", protocol: PROTOCOL_VERSION, deviceId: "dev-1", capabilities: [], roots: [] }),
      cursor: memoryCursorStore(),
      onStatus: (st) => {
        if (st.state === "online") online = true;
      },
      onMessage: (m) => {
        if (m.type === "error") sf.onError(m);
      },
      onRaw: (raw) => sf.onRaw(raw),
      backoff: { baseMs: 25, maxMs: 100 },
    });
    conn.start();
    await until(() => online);

    actions = new SpaceActions({
      files: sf,
      emit: () => undefined,
      tempDir: () => tmpdir(),
      downloadsDir: () => tmpdir(),
      pickFiles: async () => [],
      pickSavePath: async () => undefined,
      openPath: async () => "",
    });
  });

  afterEach(async () => {
    conn.stop();
    await gw.close();
  });

  it("lossless round-trip .docx через GatewayConnection, SpaceFiles и SpaceActions", async () => {
    const bp = createBlueprintFromTemplate("report", "Годовой отчёт");
    const initial = await compileDocx(bp);
    const seeded = gw.putFile("docs/annual.docx", initial.bytes);

    const read1 = await actions.readDocx("docs/annual.docx");
    expect(read1.fidelity).toBe("lossless");
    expect(read1.warnings).toEqual([]);
    expect(read1.sha256).toBe(seeded.sha256);
    expect(read1.blueprint).toEqual(bp);

    const updatedBp = {
      ...bp,
      blocks: [
        ...bp.blocks,
        { id: "b_added", type: "paragraph" as const, runs: [{ text: "Новая правка пользователя", bold: true }] },
      ],
    };
    const written = await actions.writeDocx("docs/annual.docx", updatedBp, read1.sha256);
    expect(written.sha256).not.toBe(read1.sha256);
    expect(written.file.sha256).toBe(written.sha256);

    const read2 = await actions.readDocx("docs/annual.docx");
    expect(read2.fidelity).toBe("lossless");
    expect(read2.blueprint).toEqual(updatedBp);
  });

  it("импорт внешнего .docx с предупреждениями и создание нового документа через createDocx", async () => {
    const extZip = new JSZip();
    extZip.file(
      "word/document.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:commentRangeStart w:id="0"/><w:ins w:id="1"><w:r><w:t>Внешний текст</w:t></w:r></w:ins></w:p>
        </w:body>
      </w:document>`,
    );
    extZip.file("word/comments.xml", "<w:comments/>");
    gw.putFile("inbox/external.docx", await extZip.generateAsync({ type: "uint8array" }));

    const imported = await actions.readDocx("inbox/external.docx");
    expect(imported.fidelity).toBe("imported");
    expect(imported.warnings).toContain("comments");
    expect(imported.warnings).toContain("track_changes");

    const created = await actions.createDocx({ name: "Договор поставки", template: "memo", spaceId: "spc_1" });
    expect(created.file.path).toBe("docs/dogovor-postavki.docx");
    const stored = gw.getFile("docs/dogovor-postavki.docx", "spc_1");
    expect(stored).toBeDefined();
    const reparsed = await parseDocx(stored!.bytes);
    expect(reparsed.fidelity).toBe("lossless");
    expect(reparsed.blueprint).toEqual(created.blueprint);
  });

  it("конфликт версий expectedSha256 -> conflict, повторная перезапись и отказ для viewer / ZIP-бомбы / >10 МБ", async () => {
    const bp1 = createBlueprintFromTemplate("blank", "Версия 1");
    const c1 = await compileDocx(bp1);
    gw.putFile("docs/shared.docx", c1.bytes, { spaceId: "spc_1" });

    const opened = await actions.readDocx("docs/shared.docx", "spc_1");

    // Concurrent edit on server changes sha256
    const bpServer = createBlueprintFromTemplate("blank", "Версия агента");
    const cServer = await compileDocx(bpServer);
    const serverStored = gw.putFile("docs/shared.docx", cServer.bytes, { spaceId: "spc_1" });

    const bpUser = createBlueprintFromTemplate("blank", "Версия пользователя");
    await expect(actions.writeDocx("docs/shared.docx", bpUser, opened.sha256, "spc_1")).rejects.toMatchObject({ code: "conflict" });
    // Server file was untouched by conflicted write
    expect(gw.getFile("docs/shared.docx", "spc_1")?.sha256).toBe(serverStored.sha256);

    // Explicit overwrite without expectedSha256 succeeds
    const forced = await actions.writeDocx("docs/shared.docx", bpUser, undefined, "spc_1");
    expect(forced.sha256).not.toBe(serverStored.sha256);
    const reloaded = await actions.readDocx("docs/shared.docx", "spc_1");
    expect(reloaded.blueprint.meta.title).toBe("Версия пользователя");

    // Viewer space rejects write with forbidden
    await expect(actions.writeDocx("docs/ro.docx", bpUser, undefined, "spc_viewer")).rejects.toMatchObject({ code: "forbidden" });

    // Oversized file (> 10 MiB) and ZIP traversal rejected in main
    gw.putFile("inbox/huge.docx", new Uint8Array(10 * 1024 * 1024 + 10));
    await expect(actions.readDocx("inbox/huge.docx")).rejects.toMatchObject({ code: "too_large" });

    const badZip = new JSZip();
    badZip.file("word/document.xml", "<w:document><w:body/></w:document>");
    badZip.file("../evil.txt", "boom");
    gw.putFile("inbox/bomb.docx", await badZip.generateAsync({ type: "uint8array" }));
    await expect(actions.readDocx("inbox/bomb.docx")).rejects.toMatchObject({ code: "invalid_docx" });
  });
});
