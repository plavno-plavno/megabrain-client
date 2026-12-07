import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MegabrainApi, NotificationSettings } from "@/lib/api";
import { Settings } from "./app";

let profile: NotificationSettings;
let saved: unknown[];

beforeEach(() => {
  profile = { email: "user42@example.com", phone: null, channel: "email" };
  saved = [];
  // Тот же контракт, что у mock-cortex (docs/cortex-api.md): номер в E.164, иначе 422 invalid_phone.
  (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
    getNotificationSettings: async () => ({ ok: true, value: { ...profile } }),
    saveNotificationSettings: async (s) => {
      saved.push(s);
      if (s.phone !== null && !/^\+[1-9]\d{7,14}$/.test(s.phone)) return { ok: false, error: { code: "invalid_phone", message: "номер должен быть в формате E.164" } };
      profile = { ...profile, ...s };
      return { ok: true, value: { ...profile } };
    },
  };
});
afterEach(cleanup);

describe("настройки уведомлений (4.8)", () => {
  it("conversation: Номер не указан — настройки показывают, что внешние уведомления идут на e-mail", async () => {
    render(<Settings />);
    expect((await screen.findByTestId("settings-current")).textContent).toContain("идут на e-mail");
  });

  it("conversation: Пользователь указал номер — сохраняется в cortex, показываются сохранённые значения", async () => {
    render(<Settings />);
    await screen.findByTestId("settings-current");
    fireEvent.change(screen.getByTestId("phone"), { target: { value: "+375291234567" } });
    fireEvent.click(screen.getByTestId("channel-whatsapp"));
    fireEvent.click(screen.getByTestId("settings-save"));
    await waitFor(() => expect(screen.getByTestId("settings-current").textContent).toContain("WhatsApp, номер +375291234567"));
    expect(saved).toEqual([{ phone: "+375291234567", channel: "whatsapp" }]);
  });

  it("conversation: Некорректный номер — показана причина, прежнее значение не меняется", async () => {
    render(<Settings />);
    await screen.findByTestId("settings-current");
    fireEvent.change(screen.getByTestId("phone"), { target: { value: "12345" } });
    fireEvent.click(screen.getByTestId("channel-whatsapp"));
    fireEvent.click(screen.getByTestId("settings-save"));
    expect((await screen.findByTestId("settings-msg")).textContent).toContain("E.164");
    expect(screen.getByTestId("settings-current").textContent).toContain("идут на e-mail");
    expect(profile.phone).toBeNull();
  });
});
