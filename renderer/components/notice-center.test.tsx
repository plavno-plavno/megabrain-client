import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MegabrainApi, UiEvent, SpaceSummary } from "@/lib/api";
import { NoticeCenter } from "./notice-center";

let emit: (event: UiEvent) => void;
const client = globalThis as { megabrain?: Partial<MegabrainApi> };
const open = vi.fn();
const invite = (n: number, now = Date.now()): SpaceSummary => ({
  id: "spc_" + n,
  title: "Команда " + n,
  description: "",
  status: "active",
  role: "viewer",
  unreadCount: 0,
  activeRunsCount: 0,
  invitation: { id: n, addedAt: new Date(now).toISOString(), inviter: "Дмитрий" },
});
const view = (spaces: SpaceSummary[], account = "acme:1") => <NoticeCenter key={account} userId="user:1" account={account} spaces={spaces} onOpen={open} />;
const pop = () => screen.getByTestId("notice-toast");
const bell = () => fireEvent.click(screen.getByTestId("notice-bell"));
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  localStorage.clear();
  client.megabrain = {
    onEvent: (fn) => {
      emit = fn;
      return () => {};
    },
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete client.megabrain;
  open.mockClear();
});

it("показывает приглашения по очереди, приостанавливает таймер и открывает нужный Space", () => {
  render(view([invite(2), invite(1, Date.now() - 500)]));
  expect(screen.getAllByTestId("notice-toast")).toHaveLength(1);
  expect(pop().querySelector(".notice-portrait")?.getAttribute("data-pose")).toBe("invitation");
  expect(pop().textContent).toContain("Дмитрий приглашает вас в «Команда 1»");
  act(() => vi.advanceTimersByTime(2000));
  fireEvent.mouseEnter(pop());
  act(() => vi.advanceTimersByTime(12000));
  expect(pop().textContent).toContain("Команда 1");
  fireEvent.mouseLeave(pop());
  act(() => vi.advanceTimersByTime(5100));
  expect(pop().textContent).toContain("Команда 2");
  fireEvent.click(within(pop()).getByText("Посмотреть"));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ spaceId: "spc_2" }));
  expect(screen.queryByTestId("notice-toast")).toBeNull();
  bell();
  expect(screen.getByTestId("notice-inbox").textContent).toContain("Команда 1");
  fireEvent.click(screen.getByLabelText("Прочитать все"));
  expect(screen.getByTestId("notice-bell").textContent).toBe("");
});

it("не повторяет просмотренные приглашения при смене роли, отзыве, перезапуске или смене аккаунта", () => {
  const s = invite(4);
  const { rerender } = render(view([s]));
  fireEvent.click(within(pop()).getByLabelText("Закрыть"));
  rerender(view([{ ...s, role: "editor" }]));
  expect(screen.queryByTestId("notice-toast")).toBeNull();
  rerender(view([], "acme:2"));
  bell();
  expect(screen.getByTestId("notice-inbox").textContent).not.toContain("Команда 4");
  rerender(view([s]));
  expect(screen.queryByTestId("notice-toast")).toBeNull();
  rerender(view([{ ...s, invitation: { ...s.invitation!, id: 44 } }]));
  expect(pop().textContent).toContain("Команда 4");
  act(() => emit({ kind: "space.revoked", spaceId: s.id, reason: "member_removed" }));
  expect(screen.queryByTestId("notice-toast")).toBeNull();
  expect(JSON.stringify(localStorage)).not.toMatch(/Дмитрий|Команда/);
});

it("при первом входе пропускает старые карточки, при повторном получает приглашение из офлайна", () => {
  const past = Date.now() - 86_400_000;
  const s = invite(5, past);
  const { unmount } = render(view([s]));
  expect(screen.queryByTestId("notice-toast")).toBeNull();
  unmount();
  render(view([s, invite(6, past + 500)]));
  expect(pop().textContent).toContain("Команда 6");
});

it("сворачивает всплеск сообщений, учитывает упоминания и открывает точное сообщение", () => {
  render(view([]));
  const event = {
    type: "thread.activity" as const,
    spaceId: "spc_7",
    threadId: "thr_5",
    messageId: "one",
    author: { kind: "user" as const, id: "user:2", name: "Анна" },
    preview: "Привет",
    seq: 1,
    ts: new Date().toISOString(),
    mentionedUserIds: ["user:1"],
  };
  act(() => emit({ kind: "thread.activity", event }));
  expect(screen.queryByTestId("notice-toast")).toBeNull();
  act(() => {
    emit({ kind: "thread.activity", event, announce: true });
    emit({ kind: "thread.activity", event: { ...event, messageId: "two", preview: "Проверишь?" }, announce: true });
  });
  expect(pop().querySelector(".notice-portrait")?.getAttribute("data-pose")).toBe("message");
  expect(pop().textContent).toContain("Вас упомянули");
  expect(pop().textContent).toContain("Проверишь?");
  fireEvent.click(within(pop()).getByText("Посмотреть"));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ messageId: "two", threadId: "thr_5" }));
  expect(screen.queryByTestId("notice-toast")).toBeNull();
});

it("ограничивает число всплывающих карточек, сохраняя остальные в списке", () => {
  render(view(Array.from({ length: 12 }, (_, i) => invite(i + 1))));
  for (let i = 0; i < 8; i++) fireEvent.click(within(pop()).getByLabelText("Закрыть"));
  expect(screen.queryByTestId("notice-toast")).toBeNull();
  bell();
  expect(screen.getByTestId("notice-inbox").textContent).toContain("Команда 12");
});

it("Нолик отмечает готовый результат", () => {
  render(view([]));
  act(() => emit({ kind: "dialog", event: { type: "notification", cursor: "1-0", notificationId: "n-1", title: "Отчёт готов", body: "Сводка за неделю" } }));
  expect(pop().querySelector(".notice-portrait")?.getAttribute("data-pose")).toBe("result");
});

it("показывает выпуск сразу даже при полной очереди и предлагает обновить только после проверки", () => {
  const restart = vi.fn().mockResolvedValue(true);
  client.megabrain!.restartForUpdate = restart;
  const spaces = Array.from({ length: 12 }, (_, i) => invite(i + 1));
  const { rerender } = render(view(spaces));
  const release = (phase: "ready" | "retry" | "downloading", version = "0.1.10") => act(() => emit({ kind: "client.update", update: { version, phase } }));
  release("downloading");
  expect(pop().textContent).toContain("Загружаем версию 0.1.10");
  expect(pop().querySelector(".notice-portrait")?.getAttribute("data-pose")).toBe("update");
  expect(screen.queryByText("Обновить клиент")).toBeNull();
  release("retry");
  expect(pop().textContent).toContain("Повторим автоматически");
  fireEvent.click(within(pop()).getByLabelText("Закрыть"));
  release("downloading");
  expect(pop().textContent).toContain("Дмитрий");
  release("ready");
  expect(pop().textContent).toContain("Версия 0.1.10 готова к установке");
  rerender(view([...spaces]));
  act(() => emit({ kind: "space.revoked", spaceId: "spc_5", reason: "member_removed" }));
  fireEvent.click(within(pop()).getByText("Обновить клиент"));
  expect(restart).toHaveBeenCalledWith("0.1.10");
  expect(open).not.toHaveBeenCalled();
  release("ready");
  expect(pop().textContent).toContain("Дмитрий");
  release("ready", "0.1.11");
  act(() => vi.advanceTimersByTime(7100));
  bell();
  expect(screen.getByTestId("notice-inbox").textContent).not.toContain("0.1.10");
  fireEvent.click(within(screen.getByTestId("notice-inbox")).getByText("Обновить клиент"));
  expect(restart).toHaveBeenLastCalledWith("0.1.11");
});

it("восстанавливает релиз после входа и игнорирует устаревший снимок после живого события", async () => {
  client.megabrain!.getClientUpdate = vi.fn().mockResolvedValue({ version: "1.0.0", phase: "ready" });
  const { unmount } = render(view([]));
  await act(async () => {});
  expect(pop().textContent).toContain("Версия 1.0.0");
  unmount();
  render(view([]));
  act(() => emit({ kind: "client.update", update: { version: "1.0.1", phase: "ready" } }));
  await act(async () => {});
  expect(pop().textContent).toContain("Версия 1.0.1");
});

it("сохраняет ссылки на всю серию уведомлений без текста и проверяет членство после входа", () => {
  const space = { ...invite(7), invitation: undefined };
  const { unmount } = render(view([space]));
  for (const id of ["first", "second"])
    act(() =>
      emit({
        kind: "thread.activity",
        announce: true,
        event: {
          type: "thread.activity",
          spaceId: space.id,
          threadId: "thr_5",
          messageId: id,
          seq: 2,
          author: { kind: "user", id: "user:2", name: "Анна" },
          preview: "Приватный текст",
          ts: new Date().toISOString(),
          mentionedUserIds: [],
        },
      }),
    );
  bell();
  expect(within(screen.getByTestId("notice-inbox")).getAllByText("Новое сообщение")).toHaveLength(2);
  expect(JSON.stringify(localStorage)).not.toMatch(/Анна|Приватный|Команда/);
  unmount();
  const restored = render(view([space]));
  bell();
  expect(within(screen.getByTestId("notice-inbox")).getAllByText("Команда 7")).toHaveLength(2);
  restored.unmount();
  render(view([]));
  bell();
  expect(screen.getByText("Пока нет уведомлений")).toBeTruthy();
});
