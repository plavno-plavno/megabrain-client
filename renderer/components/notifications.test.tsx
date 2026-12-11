import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MegabrainApi, NotificationSettings } from "@/lib/api";
import { NotificationPrompt, Settings } from "./notifications";

// Notification wizard (cortex change notification-setup-wizard, tasks 4.2–4.3). Stub mirrors the cortex contract:
// phone via verification code only, 6-digit code, 5 attempts; mailbox connects via browser sign-in.
let profile: NotificationSettings;
let calls: string[];
const CODE = "482913";
let attempts = 0;

beforeEach(() => {
  localStorage.clear();
  attempts = 0;
  calls = [];
  profile = { email: "user42@example.com", phone: null, channel: "email", whatsappAvailable: false, mailbox: null, mailProviders: ["google"] };
  (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
    getNotificationSettings: async () => ({ ok: true, value: { ...profile } }),
    saveNotificationSettings: async (s) => {
      calls.push(`save ${s.channel}`);
      profile = { ...profile, channel: s.channel };
      return { ok: true, value: { ...profile } };
    },
    connectMailbox: async (p) => {
      calls.push(`connect ${p}`);
      return { ok: true, value: true };
    },
    disconnectMailbox: async () => {
      profile = { ...profile, mailbox: null };
      return { ok: true, value: { ...profile } };
    },
    startPhoneVerification: async (phone) => {
      calls.push(`verify ${phone}`);
      if (!/^\+[1-9]\d{6,14}$/.test(phone)) return { ok: false, error: { code: "invalid_phone", message: "invalid" } };
      return { ok: true, value: { verificationId: "11111111-1111-4111-8111-111111111111", expiresAt: new Date(Date.now() + 600_000).toISOString() } };
    },
    confirmPhone: async (_id, code) => {
      if (code !== CODE) {
        attempts += 1;
        return attempts >= 5
          ? { ok: false, error: { code: "too_many_attempts", message: "x", attemptsLeft: 0 } }
          : { ok: false, error: { code: "wrong_code", message: "wrong code", attemptsLeft: 5 - attempts } };
      }
      profile = { ...profile, phone: "+48512345678", whatsappAvailable: true };
      return { ok: true, value: { ...profile } };
    },
    removePhone: async () => {
      profile = { ...profile, phone: null, channel: "email", whatsappAvailable: false };
      return { ok: true, value: { ...profile } };
    },
    requestTestNotification: async () => {
      calls.push("test");
      return { ok: true, value: { queued: true } };
    },
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const typeCode = (code: string) => {
  for (const [i, d] of [...code].entries()) fireEvent.change(screen.getByTestId(`otp-${i}`), { target: { value: d } });
};

describe("мастер уведомлений", () => {
  it("канал не настроен — мастер сразу спрашивает, куда присылать, с плитками WhatsApp, почты и «пока не нужно»", async () => {
    render(<Settings />);
    await screen.findByTestId("wizard-choose");
    expect(screen.getByTestId("pick-whatsapp").textContent).toContain("WhatsApp");
    expect(screen.getByTestId("pick-mail").textContent).toContain("Gmail или Outlook");
    expect(screen.getByTestId("pick-app").textContent).toContain("user42@example.com");
  });

  it("WhatsApp: номер → код в шести клетках → готово, канал WhatsApp сохранён, пробное уведомление уходит", async () => {
    render(<Settings />);
    fireEvent.click(await screen.findByTestId("pick-whatsapp"));
    fireEvent.change(screen.getByTestId("phone"), { target: { value: "+48 512 345 678" } });
    fireEvent.click(screen.getByTestId("send-code"));
    await screen.findByTestId("wizard-code");
    expect(calls).toContain("verify +48512345678");
    expect(screen.getByTestId("resend-timer").textContent).toContain("60");
    typeCode(CODE);
    expect((await screen.findByTestId("done-title")).textContent).toContain("WhatsApp");
    expect(calls).toContain("save whatsapp");
    fireEvent.click(screen.getByTestId("wizard-test"));
    expect((await screen.findByTestId("test-sent")).textContent).toContain("+48512345678");
  });

  it("неверный код — понятная причина и число оставшихся попыток; вставка кода целиком", async () => {
    render(<Settings />);
    fireEvent.click(await screen.findByTestId("pick-whatsapp"));
    fireEvent.change(screen.getByTestId("phone"), { target: { value: "+48512345678" } });
    fireEvent.click(screen.getByTestId("send-code"));
    await screen.findByTestId("wizard-code");
    typeCode("000000");
    expect((await screen.findByTestId("settings-msg")).textContent).toContain("Осталось попыток: 4");
    fireEvent.paste(screen.getByTestId("otp-0"), { clipboardData: { getData: () => `код ${CODE}` } });
    await screen.findByTestId("done-title");
  });

  it("неполный номер — подсказка с примером", async () => {
    render(<Settings />);
    fireEvent.click(await screen.findByTestId("pick-whatsapp"));
    fireEvent.change(screen.getByTestId("phone"), { target: { value: "8029123456" } });
    fireEvent.click(screen.getByTestId("send-code"));
    expect((await screen.findByTestId("settings-msg")).textContent).toContain("с кодом страны");
  });

  it("почта: Gmail открывает вход в браузере, мастер ждёт и сам продолжает, когда ящик подключён; Outlook не настроен", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Settings />);
    fireEvent.click(await screen.findByTestId("pick-mail"));
    expect((screen.getByTestId("provider-microsoft") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("provider-microsoft").textContent).toContain("не включил");
    fireEvent.click(screen.getByTestId("provider-google"));
    await screen.findByTestId("wizard-mail-wait");
    expect(calls).toContain("connect google");
    profile = { ...profile, mailbox: { provider: "google", address: "ivan@gmail.com", state: "connected" } };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await waitFor(() => expect(screen.getByTestId("done-title").textContent).toContain("Gmail"));
    expect(calls).toContain("save email");
  });

  it("настроенный канал — сводка с ящиком и предупреждение, если нужен повторный вход", async () => {
    profile = { ...profile, mailbox: { provider: "google", address: "ivan@gmail.com", state: "reauth_required" } };
    render(<Settings />);
    expect((await screen.findByTestId("reauth")).textContent).toContain("ivan@gmail.com");
    profile = { ...profile, mailbox: { provider: "google", address: "ivan@gmail.com", state: "connected" } };
    cleanup();
    render(<Settings />);
    expect((await screen.findByTestId("settings-current")).textContent).toContain("ivan@gmail.com");
    fireEvent.click(screen.getByTestId("wizard-disconnect"));
    await screen.findByTestId("wizard-choose");
  });
});

describe("приглашение в пустом диалоге", () => {
  it("Первое знакомство: без своего канала показывается приглашение; «не сейчас» прячет его насовсем", async () => {
    const setup = vi.fn();
    render(<NotificationPrompt onSetup={setup} />);
    fireEvent.click(await screen.findByTestId("notify-prompt-setup"));
    expect(setup).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("notify-prompt-dismiss"));
    expect(screen.queryByTestId("notify-prompt")).toBeNull();
    cleanup();
    render(<NotificationPrompt onSetup={setup} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("notify-prompt")).toBeNull();
  });

  it("канал уже настроен — приглашения нет", async () => {
    profile = { ...profile, phone: "+48512345678" };
    render(<NotificationPrompt onSetup={() => undefined} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("notify-prompt")).toBeNull();
  });
});
