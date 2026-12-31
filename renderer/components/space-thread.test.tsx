import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyDialog, type DialogState } from "../../src/shared/dialog";
import { spaceStreamKey } from "../../src/shared/spaces";
import type { MegabrainApi, SpaceAgentView } from "@/lib/api";
import { SpaceThreadView } from "./space-thread";

const agents: SpaceAgentView[] = [
  { agentId: "sales-report", title: "Аналитик продаж", status: "active", currentVersion: 3 },
  { agentId: "order-desk", title: "Заказы", status: "active", currentVersion: 1 },
  { agentId: "stopped-bot", title: "Отключённый бот", status: "stopped", currentVersion: 1 },
];

describe("SpaceThreadView", () => {
  it("предлагает позвать агента только при наличии активного агента и права писать", () => {
    const props = {
      spaceId: "s", threadId: "t", threadTitle: "План", agents, dialog: emptyDialog(),
      attachments: [], online: true, onRemoveAttachment: vi.fn(), onSent: vi.fn(),
    };
    const { rerender } = render(<SpaceThreadView {...props} spaceRole="editor" />);
    const empty = screen.getByTestId("space-thread-empty");
    expect(empty.textContent).toContain("упомяните агента");
    rerender(<SpaceThreadView {...props} spaceRole="editor" agents={[]} />);
    expect(empty.textContent).toContain("первое сообщение");
    rerender(<SpaceThreadView {...props} spaceRole="viewer" />);
    expect(empty.textContent).toBe("В этом треде пока нет сообщений.");
    expect(screen.queryByTitle("Нолик")).toBeNull();
  });

  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("loads the earlier page on upward scroll and does not count it as new activity", async () => {
    const olderMessages = vi.fn(async () => ({ok:true as const, value:true}));
    const markThreadRead = vi.fn();
    (globalThis as {megabrain?:Partial<MegabrainApi>}).megabrain = {olderMessages,markThreadRead};
    const props = {spaceId:"s",threadId:"t",threadTitle:"T",agents,attachments:[],online:true,onRemoveAttachment:vi.fn(),onSent:vi.fn()};
    const items=Array.from({length:50},(_,i)=>({kind:"user" as const,status:"sent" as const,seq:51+i,id:"m"+i,text:"message "+i}));
    const {rerender}=render(<SpaceThreadView {...props} spaceRole="editor" dialog={{...emptyDialog(),items,historyBefore:51}}/>);
    const feed = screen.getByTestId("space-thread-feed");
    fireEvent.scroll(feed,{target:{scrollTop:250}});
    fireEvent.scroll(feed,{target:{scrollTop:20}});
    await waitFor(()=>expect(olderMessages).toHaveBeenCalledWith({spaceId:"s",threadId:"t",beforeSeq:51}));
    expect(markThreadRead).not.toHaveBeenCalled();
    const older = items.map((it,i)=>({...it,id:"old"+i,seq:i+1}));
    rerender(<SpaceThreadView {...props} spaceRole="editor" dialog={{...emptyDialog(),items:[...older,...items]}}/>);
    expect(screen.queryByTestId("thread-load-older")).toBeNull();
    expect(olderMessages).toHaveBeenCalledTimes(1);
  });

  it("shows an explicit Atlas request to another reader without attributing nearby plain messages", () => {
    const dialog: DialogState = { ...emptyDialog(), items: [
      { kind: "user", id: "plain", status: "sent", text: "Спасибо" },
      { kind: "user", id: "request", status: "sent", text: "Проверь", addressedAgentIds: ["harness", "sales-report"],
        author: { kind: "user", id: "user:7", name: "Дмитрий" } },
      { kind: "assistant", id: "answer", final: true, text: "Готово", author: { kind: "agent", id: "harness", name: "Orchestrator", agentVersion: 6 } },
    ] };
    render(<SpaceThreadView spaceId="s" threadId="t" threadTitle="Space" spaceRole="viewer" selfUserId="user:8"
      agents={agents} dialog={dialog} attachments={[]} online onRemoveAttachment={vi.fn()} onSent={vi.fn()} />);
    const badge = screen.getByTestId("agent-recipients");
    expect(badge.textContent).toContain("Атлас");
    expect(badge.textContent).toContain("Аналитик продаж");
    expect(screen.getByTestId("agent-author").textContent).toBe("Атлас");
    expect(screen.getByTestId("agent-version").textContent).toContain("v6");
  });

  it("collaborative-spaces-ui: Отправка и отображение реплики коллеги без вызова агента", async () => {
    const sendMessage = vi.fn(
      async (_text: string, _att?: string[], _space?: { spaceId?: string; threadId?: string; mentions?: string[] }) => ({ clientMessageId: "m-1", sent: true }),
    );
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };
    const dialog: DialogState = {
      ...emptyDialog(),
      items: [
        {
          kind: "user",
          id: "u1",
          text: "Коллеги, кто проверит договор?",
          status: "sent",
          author: { kind: "user", id: "user:7", name: "Иван Петров", role: "editor" },
        },
      ],
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Общий тред"
        spaceRole="editor"
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const card = screen.getByTestId("thread-msg-user");
    expect(card.className).toContain("justify-start");
    expect(screen.getByTestId("msg-author").textContent).toBe("Иван Петров");
    expect(screen.getByTestId("msg-author-role").textContent).toBe("Редактор");

    fireEvent.change(screen.getByTestId("thread-input"), { target: { value: "Я посмотрю вечером" } });
    fireEvent.click(screen.getByTestId("thread-send"));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledWith("Я посмотрю вечером", undefined, { spaceId: "spc_1", threadId: "th_1" }));
    expect(sendMessage.mock.calls[0]?.[2]).not.toHaveProperty("mentions");
  });

  it("collaborative-spaces-ui: Отображение ответа агента с ходом инструментов и карточкой артефакта", async () => {
    const readSpaceMarkdown = vi.fn(async () => ({ ok: true as const, value: "# Итоговый отчёт\n\nВыручка выросла." }));
    const openSpaceFile = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const saveSpaceFile = vi.fn(async () => ({ ok: true as const, value: true }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { readSpaceMarkdown, openSpaceFile, saveSpaceFile };
    const dialog: DialogState = {
      ...emptyDialog(),
      items: [
        {
          kind: "assistant",
          id: "r-1",
          text: "Готово, отчёт сформирован.",
          final: true,
          author: { kind: "agent", id: "sales-report", name: "Аналитик продаж", agentVersion: 3 },
        },
        { kind: "tool", id: "tc-1", tool: "crm.query", summary: "Запрос CRM", outcome: "ok" },
        {
          kind: "tool",
          id: "tc-2",
          tool: "space.save_artifact@1",
          outcome: "ok",
          artifact: { path: "artifacts/r/report.md", title: "Итоговый отчёт", mediaType: "text/markdown" },
        },
      ],
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Отчёты"
        spaceRole="editor"
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    expect(screen.getByTestId("agent-author").textContent).toBe("Аналитик продаж");
    expect(screen.getByTestId("agent-version").textContent).toBe("v3");
    expect(screen.getByTestId("thread-tool").getAttribute("data-outcome")).toBe("ok");

    expect(screen.queryByTestId("artifact-open")).toBeNull();
    fireEvent.click(screen.getByText("Итоговый отчёт"));
    await waitFor(() => expect(readSpaceMarkdown).toHaveBeenCalledWith("artifacts/r/report.md", "spc_1"));
    expect(await screen.findByTestId("file-preview-pane")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("space-thread-main")).toBeTruthy();
    expect((await screen.findByTestId("md-preview-content")).textContent).toContain("Выручка выросла.");

    fireEvent.click(screen.getByTestId("md-preview-open-external"));
    fireEvent.click(screen.getByTestId("artifact-save"));
    expect(openSpaceFile).toHaveBeenCalledWith("artifacts/r/report.md", "spc_1");
    expect(saveSpaceFile).toHaveBeenCalledWith("artifacts/r/report.md", "spc_1");

    fireEvent.click(screen.getByTestId("md-preview-close"));
    await waitFor(() => expect(screen.queryByTestId("file-preview-pane")).toBeNull());
  });

  it("collaborative-spaces-ui: Повтор неотправленной реплики в треде при потере связи", () => {
    const retryMessage = vi.fn(async () => true);
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { retryMessage };
    const streamKey = spaceStreamKey("spc_1", "th_1");
    const dialog: DialogState = {
      ...emptyDialog(),
      items: [{ kind: "user", id: "m-offline-1", text: "Отправить позже", status: "failed" }],
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Общий"
        spaceRole="editor"
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online={false}
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("thread-retry"));
    expect(retryMessage).toHaveBeenCalledWith("m-offline-1", streamKey);
  });

  it("различает однофамильцев, сохраняет упоминание при вставке перед ним и снимает при правке имени", () => {
    const sendMessage = vi.fn(async () => ({ clientMessageId: "m-u", sent: true }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };
    render(<SpaceThreadView spaceId="s" threadId="t" threadTitle="План" spaceRole="editor"
      agents={agents} dialog={emptyDialog()} attachments={[]} online onRemoveAttachment={vi.fn()} onSent={vi.fn()}
      members={["7", "8"].map((userId) => ({ userId, role: "editor", active: true, name: "Анна", email: userId + "@example.com" }))} />);
    const input = screen.getByTestId("thread-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "@Анн" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("@Анна ");
    fireEvent.change(input, { target: { value: "Привет, @Анна ", selectionStart: 8 } });
    fireEvent.click(screen.getByTestId("thread-send"));
    expect(sendMessage).toHaveBeenCalledWith("Привет, @user:8", undefined, { spaceId: "s", threadId: "t", mentions: ["user:8"] });
    fireEvent.change(input, { target: { value: "@Анн" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.change(input, { target: { value: "@Аня " } });
    fireEvent.click(screen.getByTestId("thread-send"));
    expect(sendMessage).toHaveBeenLastCalledWith("@Аня", undefined, { spaceId: "s", threadId: "t" });
  });

  it("collaborative-spaces-ui: Выбор агента из подсказки по @ в поле ввода", async () => {
    const sendMessage = vi.fn(async () => ({ clientMessageId: "m-2", sent: true }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Отчёты"
        spaceRole="editor"
        agents={agents}
        dialog={emptyDialog()}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const input = screen.getByTestId("thread-input") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Привет @sal" } });
    expect(screen.getByTestId("mention-popover")).toBeTruthy();

    fireEvent.click(screen.getByTestId("mention-option"));
    expect(input.value).toBe("Привет @sales-report ");

    fireEvent.change(input, { target: { value: "Привет @sales-report проверь цифры" } });
    fireEvent.click(screen.getByTestId("thread-send"));

    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith("Привет @sales-report проверь цифры", undefined, {
        spaceId: "spc_1",
        threadId: "th_1",
        mentions: ["agent:sales-report"],
      }),
    );
  });

  it("collaborative-spaces-ui: Отображение только агентов реестра текущего пространства", () => {
    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Отчёты"
        spaceRole="editor"
        agents={agents}
        dialog={emptyDialog()}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByTestId("thread-input"), { target: { value: "@" } });
    const options = screen.getAllByTestId("mention-option").map((el) => el.getAttribute("data-agent-id"));
    expect(options).toEqual(["harness", "sales-report", "order-desk"]);
    expect(options).not.toContain("stopped-bot");
    expect(options).not.toContain("personal-assistant");
  });

  it("collaborative-spaces-ui: Запрет ввода, вызова агента и кнопки рассмотрения согласования для viewer", () => {
    const dialog: DialogState = {
      ...emptyDialog(),
      items: [
        { kind: "task", id: "tk-1" },
        { kind: "approval", id: "ap-1" },
      ],
      tasks: { "tk-1": { taskId: "tk-1", kind: "agent_run", title: "Сбор отчёта", status: "waiting_approval" } },
      approvals: { "ap-1": { requestId: "ap-1", tool: "erp.write", args: {}, runId: "r1", scope: "call" } },
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Наблюдение"
        spaceRole="viewer"
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    expect(screen.getByTestId("thread-task")).toBeTruthy();
    expect(screen.queryByTestId("thread-approval")).toBeNull();
    expect(screen.getByTestId("viewer-readonly-notice")).toBeTruthy();
    expect(screen.queryByTestId("thread-composer")).toBeNull();
    expect(screen.queryByTestId("thread-input")).toBeNull();
    expect(screen.queryByTestId("thread-send")).toBeNull();
    expect(screen.queryByTestId("thread-approval-open")).toBeNull();
  });

  it("безопасно экранирует HTML и ссылки в именах авторов и ответах агента (XSS)", () => {
    const dialog: DialogState = {
      ...emptyDialog(),
      items: [
        {
          kind: "user",
          id: "u-xss",
          text: '<script>window.__xss=1</script><img src=x onerror="alert(1)">',
          status: "sent",
          author: { kind: "user", id: "user:9", name: "<script>evil</script>" },
        },
        {
          kind: "assistant",
          id: "a-xss",
          text: "[клик](javascript:alert(1)) <script>alert(2)</script>",
          final: true,
          author: { kind: "agent", id: "a1", name: "<b>Bot</b>", agentVersion: 1 },
        },
      ],
    };

    const { container } = render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="XSS"
        spaceRole="editor"
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    expect(container.querySelectorAll("script")).toHaveLength(0);
    expect(screen.getByTestId("msg-author").textContent).toBe("<script>evil</script>");
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
  });

  it("Ctrl переключает режим обращения к оркестратору и обратно с голубой обводкой, но не срабатывает на Ctrl+C", async () => {
    const sendMessage = vi.fn(
      async (_text: string, _att?: string[], _space?: { spaceId?: string; threadId?: string; mentions?: string[] }) => ({
        clientMessageId: "m-ctrl",
        sent: true,
      }),
    );
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Общий тред"
        spaceRole="editor"
        agents={agents}
        dialog={emptyDialog()}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const input = screen.getByTestId("thread-input");
    const box = screen.getByTestId("thread-composer-box");
    expect(box.getAttribute("data-agent-mode")).toBe("false");
    expect(box.className).not.toContain("agent-composer-glow");

    // Ctrl+C must not toggle agent mode
    fireEvent.keyDown(input, { key: "Control", ctrlKey: true });
    fireEvent.keyDown(input, { key: "c", ctrlKey: true });
    fireEvent.keyUp(input, { key: "Control" });
    expect(box.getAttribute("data-agent-mode")).toBe("false");

    // Short Ctrl tap activates the orchestrator with a soft blue glow
    fireEvent.keyDown(input, { key: "Control", ctrlKey: true });
    fireEvent.keyUp(input, { key: "Control" });
    expect(box.getAttribute("data-agent-mode")).toBe("true");
    expect(box.getAttribute("data-target-agent")).toBe("harness");
    expect(box.className).toContain("agent-composer-glow");
    expect(screen.getByTestId("agent-target-badge").textContent).toContain("Атлас");

    fireEvent.change(input, { target: { value: "Собери итоги треда" } });
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith("Собери итоги треда", undefined, {
        spaceId: "spc_1",
        threadId: "th_1",
        mentions: ["agent:harness"],
      }),
    );

    // Pressing Ctrl again switches back to a regular message to colleagues
    fireEvent.keyDown(input, { key: "Control", ctrlKey: true });
    fireEvent.keyUp(input, { key: "Control" });
    expect(box.getAttribute("data-agent-mode")).toBe("false");
    expect(box.getAttribute("data-target-agent")).toBe("");
    expect(screen.queryByTestId("agent-target-badge")).toBeNull();

    fireEvent.change(input, { target: { value: "Обычная заметка" } });
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() => expect(sendMessage).toHaveBeenLastCalledWith("Обычная заметка", undefined, { spaceId: "spc_1", threadId: "th_1" }));
    expect(sendMessage.mock.calls[1]?.[2]).not.toHaveProperty("mentions");
  });

  it("удержание Ctrl открывает список доступных агентов треда, а выбор адресата сохраняет голубую обводку", async () => {
    const sendMessage = vi.fn(
      async (_text: string, _att?: string[], _space?: { spaceId?: string; threadId?: string; mentions?: string[] }) => ({
        clientMessageId: "m-hold",
        sent: true,
      }),
    );
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Общий тред"
        spaceRole="editor"
        agents={agents}
        dialog={emptyDialog()}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const input = screen.getByTestId("thread-input");
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(input, { key: "Control", ctrlKey: true });
      act(() => {
        vi.advanceTimersByTime(400);
      });
      fireEvent.keyUp(input, { key: "Control" });
    } finally {
      vi.useRealTimers();
    }

    expect(screen.getByTestId("ctrl-agent-picker")).toBeTruthy();
    const ids = screen.getAllByTestId("ctrl-agent-option").map((el) => el.getAttribute("data-agent-id"));
    expect(ids).toEqual(["harness", "sales-report", "order-desk"]);
    expect(ids).not.toContain("stopped-bot");

    const salesOption = screen.getAllByTestId("ctrl-agent-option").find((el) => el.getAttribute("data-agent-id") === "sales-report")!;
    fireEvent.mouseDown(salesOption);

    const box = screen.getByTestId("thread-composer-box");
    expect(screen.queryByTestId("ctrl-agent-picker")).toBeNull();
    expect(box.getAttribute("data-agent-mode")).toBe("true");
    expect(box.getAttribute("data-target-agent")).toBe("sales-report");
    expect(box.className).toContain("agent-composer-glow");

    fireEvent.change(input, { target: { value: "Покажи выручку за неделю" } });
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith("Покажи выручку за неделю", undefined, {
        spaceId: "spc_1",
        threadId: "th_1",
        mentions: ["agent:sales-report"],
      }),
    );

    // Clearing and an explicit @mention in text also enable the blue glow
    fireEvent.click(screen.getByTestId("agent-target-clear"));
    expect(box.getAttribute("data-agent-mode")).toBe("false");
    fireEvent.change(input, { target: { value: "Привет @sales-report" } });
    expect(box.getAttribute("data-agent-mode")).toBe("true");
    expect(box.className).toContain("agent-composer-glow");
  });

  it("подставляет настоящее имя и роль участника из space.members вместо user:ID", () => {
    const dialog: DialogState = {
      ...emptyDialog(),
      items: [
        {
          kind: "user",
          id: "u-raw",
          text: "Все изменения прод-конфигурации фиксируем в docs/release-checklist.md перед выкладкой.",
          status: "sent",
          author: { kind: "user", id: "user:2", name: "user:2" },
        },
      ],
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Регламент"
        spaceRole="editor"
        members={[
          { userId: "user:2", ref: "user:2", email: "employee@acme.local", name: "Иван Сотрудник", active: true, role: "owner" },
        ]}
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    expect(screen.getByTestId("msg-author").textContent).toBe("Иван Сотрудник");
    expect(screen.getByTestId("msg-author-role").textContent).toBe("Владелец");
  });

  it("показывает приветствие один раз, после ответа убирает статус запуска и сохраняет другие задачи", () => {
    const cancelTask = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { cancelTask };
    const task = { taskId: "r1", kind: "agent_run" as const, title: "привет", status: "running" as const };
    const dialog: DialogState = {
      ...emptyDialog(),
      items: [{ kind: "user", id: "m1", text: "привет", status: "sent" }, { kind: "task", id: task.taskId }],
      tasks: { r1: task },
    };
    const props = {
      spaceId: "spc_1", threadId: "th_1", threadTitle: "Тест", spaceRole: "editor" as const,
      agents, attachments: [], online: true, onRemoveAttachment: vi.fn(), onSent: vi.fn(),
    };
    const { rerender } = render(<SpaceThreadView {...props} dialog={dialog} />);
    expect(screen.getAllByText("привет")).toHaveLength(1);
    expect(screen.getByTestId("thread-task").textContent).not.toContain("привет");
    fireEvent.click(screen.getByTestId("thread-task-cancel"));
    expect(cancelTask).toHaveBeenCalledWith("r1");

    const completed: DialogState = {
      ...dialog,
      items: [...dialog.items, { kind: "assistant", id: "m2", text: "Привет! Чем помочь?", final: true, runId: "r1" }],
      tasks: { r1: { ...task, status: "completed" } },
    };
    rerender(<SpaceThreadView {...props} dialog={completed} />);
    expect(screen.getByText("привет")).toBeTruthy();
    expect(screen.getByText("Привет! Чем помочь?")).toBeTruthy();
    expect(screen.queryByTestId("thread-task")).toBeNull();
    expect(screen.queryByText("Завершена")).toBeNull();

    const restored: DialogState = {
      ...completed,
      items: [...completed.items.filter((x) => x.kind !== "task"), { kind: "task", id: "r1" }, { kind: "task", id: "w1" }],
      tasks: { ...completed.tasks, w1: { taskId: "w1", kind: "watch", title: "Контроль остатков", status: "completed" } },
    };
    rerender(<SpaceThreadView {...props} dialog={restored} />);
    expect(screen.getByTestId("thread-task").textContent).toContain("Контроль остатков");
    expect(screen.getAllByText("привет")).toHaveLength(1);
  });

  it("заменяет user:ID и убирает префикс контекста в устаревшем заголовке карточки задачи треда", () => {
    const dialog: DialogState = {
      ...emptyDialog(),
      items: [{ kind: "task", id: "t-legacy" }],
      tasks: {
        "t-legacy": {
          taskId: "t-legacy",
          kind: "agent_run",
          title: "Контекст переписки в треде:\n[user:2]: привет\n[harness]: Привет! Чем помочь?",
          status: "failed",
        },
      },
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Регламент"
        spaceRole="editor"
        members={[
          { userId: "user:2", ref: "user:2", email: "employee@acme.local", name: "Иван Сотрудник", active: true, role: "owner" },
        ]}
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const taskText = screen.getByTestId("thread-task").textContent ?? "";
    expect(taskText).toContain("[Иван Сотрудник]: привет");
    expect(taskText).toContain("[Атлас]: Привет! Чем помочь?");
    expect(taskText).not.toContain("Контекст переписки в треде:");
    expect(taskText).not.toContain("user:2");
  });

  it("поддерживает drag-and-drop по всей области треда, вставку файла и выбор скрепкой", async () => {
    const streamKey = spaceStreamKey("spc_1", "th_1");
    const attachFiles = vi
      .fn<NonNullable<MegabrainApi["attachFiles"]>>()
      .mockResolvedValueOnce(["a-1"])
      .mockRejectedValueOnce(new Error("picker failed"));
    const attachDropped = vi
      .fn<NonNullable<MegabrainApi["attachDropped"]>>()
      .mockResolvedValue(["a-2"]);
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { attachFiles, attachDropped };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Вложения"
        spaceRole="editor"
        agents={agents}
        dialog={emptyDialog()}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    const main = screen.getByTestId("space-thread-main");
    const feed = screen.getByTestId("space-thread-feed");
    const file1 = new File(["hello"], "report.md", { type: "text/markdown" });
    const file2 = new File(["data"], "notes.txt", { type: "text/plain" });
    const file3 = new File(["img"], "shot.png", { type: "image/png" });

    // Dragging over the feed (outside the bottom composer) shows an overlay and does not reset when entering a nested node.
    fireEvent.dragEnter(main, { dataTransfer: { types: ["Files"] } });
    expect(screen.getByTestId("thread-drop-overlay")).toBeTruthy();
    fireEvent.dragEnter(feed, { dataTransfer: { types: ["Files"] } });
    fireEvent.dragLeave(feed, { dataTransfer: { types: ["Files"] } });
    expect(screen.getByTestId("thread-drop-overlay")).toBeTruthy();

    fireEvent.drop(feed, { dataTransfer: { types: ["Files"], files: [file1] } });
    await waitFor(() => expect(attachDropped).toHaveBeenCalledWith([file1], { spaceId: "spc_1", streamKey, originThreadId: "th_1" }));
    expect(screen.queryByTestId("thread-drop-overlay")).toBeNull();

    // Drag-and-drop directly onto the main thread panel.
    fireEvent.drop(main, { dataTransfer: { types: ["Files"], files: [file2] } });
    await waitFor(() => expect(attachDropped).toHaveBeenCalledWith([file2], { spaceId: "spc_1", streamKey, originThreadId: "th_1" }));

    // Pasting a file from the clipboard into the thread input field.
    fireEvent.paste(screen.getByTestId("thread-input"), { clipboardData: { files: [file3] } });
    await waitFor(() => expect(attachDropped).toHaveBeenCalledWith([file3], { spaceId: "spc_1", streamKey, originThreadId: "th_1" }));

    // Paperclip button and error display when the picker dialog rejects.
    fireEvent.click(screen.getByTestId("thread-attach"));
    await waitFor(() => expect(attachFiles).toHaveBeenCalledWith({ spaceId: "spc_1", streamKey, originThreadId: "th_1" }));
    fireEvent.click(screen.getByTestId("thread-attach"));
    expect((await screen.findByTestId("thread-file-msg")).textContent).toContain("Не удалось выбрать файл.");

    // Empty attachDropped result (no local path) shows a hint about the paperclip button.
    attachDropped.mockResolvedValueOnce([]);
    fireEvent.drop(main, { dataTransfer: { types: ["Files"], files: [file1] } });
    expect((await screen.findByTestId("thread-file-msg")).textContent).toContain("Выберите его через кнопку скрепки");

    // Drag-and-drop / paste via `.items` (when `.files` is empty) and GNOME portal types (`application/vnd.portal.filetransfer`).
    fireEvent.dragEnter(main, { dataTransfer: { types: ["application/vnd.portal.filetransfer"] } });
    expect(screen.getByTestId("thread-drop-overlay")).toBeTruthy();
    fireEvent.drop(main, {
      dataTransfer: {
        types: ["application/vnd.portal.filetransfer"],
        files: [],
        items: [{ kind: "file", getAsFile: () => file1 }],
      },
    });
    await waitFor(() => expect(attachDropped).toHaveBeenCalledWith([file1], { spaceId: "spc_1", streamKey, originThreadId: "th_1" }));

    fireEvent.paste(screen.getByTestId("thread-input"), {
      clipboardData: {
        files: [],
        items: [{ kind: "file", getAsFile: () => file3 }],
      },
    });
    await waitFor(() => expect(attachDropped).toHaveBeenCalledWith([file3], { spaceId: "spc_1", streamKey, originThreadId: "th_1" }));
  });

  it("отправляет сообщение с готовым вложением и открывает .md вложение в правой split-панели 60%", async () => {
    const streamKey = spaceStreamKey("spc_1", "th_1");
    const sendMessage = vi.fn(async () => ({ clientMessageId: "m-att-1", sent: true }));
    const readSpaceMarkdown = vi.fn(async () => ({ ok: true as const, value: "# Вложенный отчёт\n\nСодержимое." }));
    const onSent = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage, readSpaceMarkdown };

    const dialog: DialogState = {
      ...emptyDialog(),
      items: [
        {
          kind: "user",
          id: "u-att",
          text: "Посмотри отчёт",
          status: "sent",
          attachments: ["inbox/notes.md"],
          author: { kind: "user", id: "user:2", name: "Иван" },
        },
      ],
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Вложения"
        spaceRole="editor"
        agents={agents}
        dialog={dialog}
        attachments={[
          {
            kind: "attachment",
            id: "a-ready",
            name: "draft.pdf",
            size: 1024,
            state: "ready",
            path: "inbox/draft.pdf",
            spaceId: "spc_1",
            streamKey,
          },
        ]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={onSent}
      />,
    );

    expect(screen.getByTestId("thread-attachments")).toBeTruthy();
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith("Посмотри приложенные файлы.", ["inbox/draft.pdf"], {
        spaceId: "spc_1",
        threadId: "th_1",
      }),
    );
    expect(onSent).toHaveBeenCalledWith(streamKey);

    fireEvent.click(screen.getByTestId("sent-attachment"));
    await waitFor(() => expect(readSpaceMarkdown).toHaveBeenCalledWith("inbox/notes.md", "spc_1"));
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((await screen.findByTestId("md-preview-content")).textContent).toContain("Содержимое.");
  });

  it("page-generation-progress: Клик по карточке HTML-артефакта открывает встроенный предпросмотр", async () => {
    const openPagePreview = vi.fn(async () => ({
      ok: true as const,
      value: { previewId: "p-0123456789abcdef", electronVersion: "45.7.0", sha256: "c".repeat(64), bytes: 4096 },
    }));
    const setPagePreviewBounds = vi.fn(async () => true);
    const setPagePreviewVisible = vi.fn(async () => true);
    const closePagePreview = vi.fn(async () => true);
    const readPageReport = vi.fn(async () => ({
      ok: true as const,
      value: { status: "passed" as const, kind: "presentation", build: { electron: "45.7.0" } },
    }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      openPagePreview,
      setPagePreviewBounds,
      setPagePreviewVisible,
      closePagePreview,
      readPageReport,
      onEvent: () => () => undefined,
    };

    const dialog: DialogState = {
      ...emptyDialog(),
      items: [
        {
          kind: "page_progress",
          id: "run_p1",
          runId: "run_p1",
          parentRunId: "parent_p1",
          phase: "done",
          completedSteps: ["analyze", "plan", "generate", "behavior", "check", "visual"],
          iteration: 1,
          maxIterations: 3,
          collapsed: true,
        },
        {
          kind: "tool",
          id: "tc_page_1",
          tool: "page.create@1",
          outcome: "ok",
          artifact: {
            path: "artifacts/page-builder/run_p1/deck.html",
            title: "Презентация стратегии",
            mediaType: "text/html",
            page: {
              sha256: "c".repeat(64),
              status: "passed",
              electron: "45.7.0",
              reportPath: "artifacts/page-builder/run_p1/deck.report.json",
              kind: "presentation",
            },
          },
        },
      ],
    };

    const { rerender } = render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Стратегия"
        spaceRole="editor"
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    expect(screen.getByTestId("page-progress-card").dataset.collapsed).toBe("true");
    expect(screen.getByTestId("artifact-page-kind").textContent).toBe("Презентация");

    fireEvent.click(screen.getByTestId("artifact"));
    await waitFor(() =>
      expect(openPagePreview).toHaveBeenCalledWith({
        path: "artifacts/page-builder/run_p1/deck.html",
        spaceId: "spc_1",
        expectedSha256: "c".repeat(64),
        reportPath: "artifacts/page-builder/run_p1/deck.report.json",
      }),
    );
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("space-thread-main").className).toContain("overflow-x-hidden");

    // Switching threads closes the preview pane and disposes WebContentsView.
    rerender(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_2"
        threadTitle="Другой тред"
        spaceRole="editor"
        agents={agents}
        dialog={emptyDialog()}
        attachments={[]}
        online
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.queryByTestId("file-preview-pane")).toBeNull());
    expect(closePagePreview).toHaveBeenCalledWith("p-0123456789abcdef");
  });

  it("workspace-search-ui: Сочетание Ctrl и K в треде пространства не открывает меню выбора агента", async () => {
    vi.useFakeTimers();
    try {
      render(
        <SpaceThreadView
          spaceId="spc_1"
          threadId="th_1"
          threadTitle="Обсуждение"
          spaceRole="editor"
          agents={agents}
          dialog={emptyDialog()}
          attachments={[]}
          online
          onRemoveAttachment={vi.fn()}
          onSent={vi.fn()}
        />,
      );

      const input = screen.getByTestId("thread-input") as HTMLTextAreaElement;
      input.focus();

      // Press Control, then Ctrl+K (simulating shortcut opening workspace search), then blur & release Control
      fireEvent.keyDown(input, { key: "Control", ctrlKey: true });
      fireEvent.keyDown(input, { key: "k", code: "KeyK", ctrlKey: true });
      fireEvent.blur(input);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      fireEvent.keyUp(input, { key: "Control", ctrlKey: false });

      expect(screen.queryByTestId("ctrl-agent-picker")).toBeNull();
      expect(screen.queryByTestId("agent-target-badge")).toBeNull();
      expect(screen.getByTestId("thread-composer-box").dataset.agentMode).toBe("false");

      // Also verify non-Latin layout (Russian "л" with physical KeyK)
      input.focus();
      fireEvent.keyDown(input, { key: "Control", ctrlKey: true });
      fireEvent.keyDown(input, { key: "л", code: "KeyK", ctrlKey: true });
      fireEvent.keyUp(input, { key: "Control", ctrlKey: false });
      expect(screen.queryByTestId("ctrl-agent-picker")).toBeNull();
      expect(screen.queryByTestId("agent-target-badge")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("quota-indicator-ui: Жёсткий стоп по бюджету отдела в Space-треде", () => {
    const sendMessage = vi.fn();
    const onCheckQuota = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };
    const quota = {
      scope: "department" as const,
      window: "weekly" as const,
      limit: 5_000_000,
      used: 5_000_000,
      remaining: 0 as const,
      resetsAt: new Date(Date.now() + 7_200_000).toISOString(),
      departmentName: "Отдел продаж",
    };
    const dialog: DialogState = {
      ...emptyDialog(),
      items: [{ kind: "quota_exceeded", id: "q-1", quota }],
    };

    render(
      <SpaceThreadView
        spaceId="spc_1"
        threadId="th_1"
        threadTitle="Отчёты"
        spaceRole="editor"
        agents={agents}
        dialog={dialog}
        attachments={[]}
        online
        quotaBlockedBy={quota}
        onCheckQuota={onCheckQuota}
        onRemoveAttachment={vi.fn()}
        onSent={vi.fn()}
      />,
    );

    expect(screen.getByTestId("quota-exceeded-card").textContent).toContain("Отдел продаж");
    expect(screen.getByTestId("quota-lock-banner").textContent).toContain("Отдел продаж");
    fireEvent.change(screen.getByTestId("thread-input"), { target: { value: "Попробую отправить" } });
    const sendBtn = screen.getByTestId("thread-send") as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true);
    fireEvent.keyDown(screen.getByTestId("thread-input"), { key: "Enter" });
    expect(sendMessage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("quota-lock-check"));
    expect(onCheckQuota).toHaveBeenCalledTimes(1);
  });

  it("client-ui-performance: Виртуализация длинной ленты чата свыше 50 сообщений", async () => {
    const readSpaceText = vi.fn(async () => ({ ok: true as const, value: "# Документ" }));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      readSpaceText,
      readSpaceMarkdown: readSpaceText,
    };

    const items: DialogState["items"] = Array.from({ length: 300 }, (_, i) => {
      const n = i + 1;
      if (n % 2 === 1) {
        return {
          kind: "user" as const,
          id: `m-${n}`,
          text: `Сообщение пользователя #${n}`,
          status: "sent" as const,
          seq: n,
          author: { kind: "user" as const, id: "user:1", name: "Анна" },
        };
      }
      return {
        kind: "assistant" as const,
        id: `m-${n}`,
        text: n === 300 ? "Итог по отчёту [1]" : `Ответ агента #${n}`,
        final: true,
        seq: n,
        author: { kind: "agent" as const, id: "harness", name: "Оркестратор" },
        ...(n === 300
          ? {
              citations: [
                {
                  index: 1,
                  citationId: "cit-300",
                  scope: "shared:spc_1",
                  spaceId: "spc_1",
                  sourceId: "docs/summary.md",
                  filePath: "docs/summary.md",
                  title: "summary.md",
                  snippet: "Итог",
                  anchor: { kind: "doc" as const, heading: "Итог" },
                },
              ],
            }
          : {}),
      };
    });

    const dialog: DialogState = { ...emptyDialog(), items };
    const baseProps = {
      spaceId: "spc_1",
      threadId: "th_long",
      threadTitle: "Длинный тред",
      spaceRole: "editor" as const,
      lastReadSeq: 300,
      agents,
      dialog,
      attachments: [],
      online: true,
      onRemoveAttachment: vi.fn(),
      onSent: vi.fn(),
    };

    const { container, rerender } = render(<SpaceThreadView {...baseProps} />);

    // Feed switches to virtualized mode (> 50 messages), mounts <= 60 items, keeps latest message visible, 0 inline styles.
    expect(screen.getByTestId("thread-column").getAttribute("data-virtualized")).toBe("true");
    const mountedNodes = container.querySelectorAll("[data-virtual-feed-item]");
    expect(mountedNodes.length).toBeGreaterThan(0);
    expect(mountedNodes.length).toBeLessThanOrEqual(60);
    expect(container.querySelector('[data-virtual-spacer="top"]')).not.toBeNull();
    expect(container.querySelector('[data-message-id="m-300"]')).not.toBeNull();
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // Clicking a citation inside the virtualized feed opens the 60% split pane without any dialog.
    fireEvent.click(screen.getByTestId("citation-chip"));
    const pane = await screen.findByTestId("file-preview-pane");
    expect(pane.className).toContain("w-[60%]");
    expect(container.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);

    // Focusing an early message (#42) shifts the virtualized window, highlights it, and keeps <= 60 mounted nodes.
    rerender(<SpaceThreadView {...baseProps} focusTarget={{ nonce: 1, messageId: "m-42", seq: 42 }} />);
    await waitFor(() => {
      const targetEl = container.querySelector('[data-message-id="m-42"]');
      expect(targetEl).not.toBeNull();
      expect(targetEl?.getAttribute("data-search-highlighted")).toBe("true");
    });
    expect(container.querySelectorAll("[data-virtual-feed-item]").length).toBeLessThanOrEqual(60);
    expect(container.querySelectorAll("[style]")).toHaveLength(0);
  });
});

describe("Space team composer", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });
  const props = {
    spaceId: "spc_1", threadId: "th_1", threadTitle: "Team", spaceRole: "editor" as const,
    agents, dialog: emptyDialog(), attachments: [], online: true, onRemoveAttachment: vi.fn(), onSent: vi.fn(),
  };

  it("combines checkboxes and @mentions in one request, clears the selection, hides stopped agents", () => {
    const sendMessage = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };
    render(<SpaceThreadView {...props} />);
    fireEvent.click(screen.getByTestId("team-trigger"));
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText("Аналитик продаж"));
    fireEvent.click(screen.getByLabelText("Заказы"));
    fireEvent.change(screen.getByTestId("thread-input"), { target: { value: "@order-desk проверьте план @user:12" } });
    expect(screen.getByTestId("team-count").textContent).toContain("2");
    fireEvent.click(screen.getByTestId("thread-send"));
    expect(sendMessage).toHaveBeenCalledWith("@order-desk проверьте план @user:12", undefined, {
      spaceId: "spc_1", threadId: "th_1", mentions: ["agent:sales-report", "agent:order-desk", "user:12"],
    });
    expect(screen.queryByTestId("agent-target-badge")).toBeNull();
  });

  it("keeps automatic and manual requests distinct and blocks a stale selection", () => {
    const sendMessage = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };
    const view = render(<SpaceThreadView {...props} />);
    fireEvent.click(screen.getByTestId("team-trigger"));
    fireEvent.click(screen.getByTestId("team-auto"));
    fireEvent.change(screen.getByTestId("thread-input"), { target: { value: "@order-desk report" } });
    expect((screen.getByTestId("thread-send") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("thread-input"), { target: { value: "report" } });
    fireEvent.click(screen.getByTestId("thread-send"));
    expect(sendMessage).toHaveBeenCalledWith("report", undefined, {
      spaceId: "spc_1", threadId: "th_1", mentions: ["agent:harness", "team:auto"],
    });
    fireEvent.click(screen.getByTestId("team-trigger"));
    fireEvent.click(screen.getByLabelText("Заказы"));
    fireEvent.change(screen.getByTestId("thread-input"), { target: { value: "stock" } });
    view.rerender(<SpaceThreadView {...props} agents={[]} />);
    fireEvent.keyDown(screen.getByTestId("thread-input"), { key: "Enter" });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    view.rerender(<SpaceThreadView {...props} spaceRole="viewer" />);
    expect(screen.queryByTestId("team-trigger")).toBeNull();
  });

  it("sends participation commands to the thread even when an agent is selected", () => {
    const sendMessage = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };
    render(<SpaceThreadView {...props} />);
    fireEvent.click(screen.getByTestId("team-trigger"));
    expect(screen.getByTestId("team-picker").textContent).toContain("/quiet");
    fireEvent.click(screen.getByTestId("team-auto"));
    for (const value of ["/quiet", "/participate"]) {
      fireEvent.change(screen.getByTestId("thread-input"), { target: { value } });
      fireEvent.click(screen.getByTestId("thread-send"));
      expect(sendMessage).toHaveBeenLastCalledWith(value, undefined, { spaceId: "spc_1", threadId: "th_1" });
    }
  });

  it("labels parallel runs and stops only the selected one", () => {
    const cancelTask = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { cancelTask };
    const tasks = agents.slice(0, 2).map(({ agentId, title }) => ({
      taskId: agentId, status: "running" as const, kind: "agent_run" as const, title: "report",
      author: { kind: "agent" as const, id: agentId, name: title },
    }));
    render(<SpaceThreadView {...props} dialog={{ ...emptyDialog(), tasks: Object.fromEntries(tasks.map(t => [t.taskId, t])),
      items: tasks.map(t => ({ kind: "task", id: t.taskId })) }} />);
    expect(screen.getAllByTestId("thread-task").map(el => el.textContent)).toEqual([expect.stringContaining("Аналитик продаж"), expect.stringContaining("Заказы")]);
    fireEvent.click(screen.getAllByTestId("thread-task-cancel")[1]!);
    expect(cancelTask).toHaveBeenCalledWith("order-desk");
    expect(cancelTask).toHaveBeenCalledTimes(1);
  });
});

it("sends an inline clarification to the initiator's active task without launching another agent", () => {
  const sendMessage = vi.fn();
  (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { sendMessage };
  const taskId = "run/acme/1234567812345678";
  const task = { taskId, title: "Report", kind: "agent_run" as const, status: "running" as const, initiatedBy: "user:42",
    author: { kind: "agent" as const, id: "sales-report", name: "Sales" } };
  const dialog: DialogState = { ...emptyDialog(), tasks: { [taskId]: task }, items: [{ kind: "task", id: taskId }] };
  const props = { spaceId: "spc_1", threadId: "th_1", threadTitle: "Team", spaceRole: "editor" as const,
    agents, dialog, attachments: [], online: true, onRemoveAttachment: vi.fn(), onSent: vi.fn() };
  const view = render(<SpaceThreadView {...props} selfUserId="user:8" />);
  try {
    expect(screen.queryByTestId("thread-task-clarify")).toBeNull();
    view.rerender(<SpaceThreadView {...props} selfUserId="user:42" />);
    fireEvent.click(screen.getByTestId("thread-task-clarify"));
    const input = screen.getByLabelText("Уточнение для Sales");
    fireEvent.change(input, { target: { value: "Q1" } });
    fireEvent.submit(input.closest("form")!);
    expect(sendMessage).toHaveBeenCalledWith("Q1", undefined, { spaceId: "spc_1", threadId: "th_1", mentions: ["team:follow:" + taskId] });
  } finally {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  }
});
