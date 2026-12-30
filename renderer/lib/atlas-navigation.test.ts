import { describe, expect, it, vi } from "vitest";
import type { MegabrainApi } from "./api";
import { atlasIntent, checkAccess, privateQuestion } from "./atlas-navigation";

describe("Atlas only handles local navigation intent", () => {
  it.each([
    "Переведи сообщение на английский",
    "Открой тред Релиз и отправь сообщение",
    "Обсуди контекст",
    "https://example.com",
    "Напоминание о встрече",
    "Создай тред Релиз",
    "Покажи мои поручения",
  ])("leaves work to the assistant: %s", (text) => {
    expect(atlasIntent(text)).toBeUndefined();
  });
  it.each([
    ["Открой #показ в пространстве Орбита", "thread"],
    ["Покажи, где добавить участника", "invite"],
    ["Где создать новый диалог?", "new-dialog"],
    ["Открой тред Релиз и покажи где прикрепить файл", "thread-attach"],
    ["Покажи, где подключить контекст", "attach-context"],
    ["Open #launch", "thread"],
    ["Где личные сообщения?", "direct"],
    ["Открой уведомления", "bell"],
  ])("recognizes %s", (text, anchor) => expect(atlasIntent(text)?.anchor).toBe(anchor));
  it("suggests before navigating for questions", () => {
    expect(atlasIntent("Где подключить контекст?")?.suggest).toBe(true);
    expect(atlasIntent("Открой #показ в пространстве Орбита")).toMatchObject({ space: "Орбита", query: "показ" });
  });
  it("recognizes a misspelled private chat request", () => {
    expect(privateQuestion("@Атлас а мы можем с тобой создать секреный чат")).toBe(true);
    expect(privateQuestion("Проверь бюджет и я напишу в тред")).toBe(false);
  });
  it("refuses a viewer and does not search member data", async () => {
    const getSpace = vi.fn(async () => ({ ok: true, value: { id: "s", status: "active", role: "viewer" } }));
    const client = { getSpace } as unknown as MegabrainApi;
    await expect(checkAccess({ goal: atlasIntent("Покажи где пригласить коллегу")!, spaceId: "s", title: "Project" }, client)).rejects.toThrow("owner");
  });
});
