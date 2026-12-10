import { describe, expect, it } from "vitest";
import { withExtensions } from "./space-files.js";
import { parseSpaceStreamKey, PERSONAL_STREAM_KEY, spaceStreamKey, ThreadMessageEvent } from "./spaces.js";

describe("collaborative-spaces: схемы и расширения потока", () => {
  it("spaceStreamKey и parseSpaceStreamKey поддерживают клиентский и серверный формат ключей", () => {
    expect(PERSONAL_STREAM_KEY).toBe("personal");
    expect(spaceStreamKey("spc_1", "thr_2")).toBe("space:spc_1:thread:thr_2");
    expect(parseSpaceStreamKey("space:spc_1:thread:thr_2")).toEqual({ spaceId: "spc_1", threadId: "thr_2" });
    expect(parseSpaceStreamKey("thread/acme/spc_1/thr_2")).toEqual({ spaceId: "spc_1", threadId: "thr_2" });
    expect(parseSpaceStreamKey("personal")).toBeUndefined();
  });

  it("withExtensions сохраняет валидную атрибуцию/метаданные пространства и отбрасывает невалидные расширения", () => {
    const out = withExtensions(
      { type: "assistant.message", cursor: "c1", responseId: "r1", text: "ok" },
      {
        type: "assistant.message",
        cursor: "c1",
        responseId: "r1",
        text: "ok",
        spaceId: "spc_1",
        threadId: "thr_1",
        runId: "run_1",
        author: { kind: "agent", id: "sales-report", name: "Sales", agentVersion: 3 },
      },
    );
    expect(out).toMatchObject({
      spaceId: "spc_1",
      threadId: "thr_1",
      runId: "run_1",
      author: { kind: "agent", id: "sales-report", name: "Sales", agentVersion: 3 },
    });

    const bad = withExtensions(
      { type: "assistant.message", cursor: "c2", responseId: "r2", text: "ok" },
      {
        type: "assistant.message",
        cursor: "c2",
        responseId: "r2",
        text: "ok",
        spaceId: "../escape",
        author: { kind: "robot", id: "", name: 123 },
      },
    );
    expect((bad as Record<string, unknown>).spaceId).toBeUndefined();
    expect((bad as Record<string, unknown>).author).toBeUndefined();
  });

  it("withExtensions восстанавливает вложения, author и метаданные согласования в stream.snapshot", () => {
    const snap = withExtensions(
      {
        type: "stream.snapshot",
        cursor: "c5",
        messages: [{ role: "user", id: "m1", text: "Файл" }],
        pendingApprovals: [{ requestId: "q1", tool: "mcp_erp", args: {}, runId: "r1", scope: "call" }],
        tasks: [],
      },
      {
        type: "stream.snapshot",
        cursor: "c5",
        spaceId: "spc_1",
        threadId: "thr_1",
        messages: [
          {
            role: "user",
            id: "m1",
            text: "Файл",
            attachments: ["inbox/brief.pdf"],
            author: { kind: "user", id: "u1", name: "Elena" },
          },
        ],
        pendingApprovals: [
          {
            requestId: "q1",
            tool: "mcp_erp",
            args: {},
            runId: "r1",
            scope: "call",
            spaceId: "spc_1",
            spaceTitle: "Romashka",
            threadId: "thr_1",
            threadTitle: "Q4 Launch",
            initiatedBy: "Elena",
          },
        ],
        tasks: [],
      },
    );
    expect(snap).toMatchObject({
      spaceId: "spc_1",
      threadId: "thr_1",
      messages: [{ id: "m1", attachments: ["inbox/brief.pdf"], author: { kind: "user", id: "u1", name: "Elena" } }],
      pendingApprovals: [{ requestId: "q1", spaceTitle: "Romashka", threadTitle: "Q4 Launch", initiatedBy: "Elena" }],
    });

    const parsedThreadMsg = ThreadMessageEvent.safeParse({
      type: "thread.message",
      cursor: "c9",
      messageId: "tm1",
      spaceId: "spc_1",
      threadId: "thr_1",
      author: { kind: "user", id: "u2", name: "Dmitri" },
      text: "Привет!",
    });
    expect(parsedThreadMsg.success).toBe(true);
  });
});
