import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { avatarInitials, avatarToneIndex, OrchestratorAvatar, UserAvatar } from "./user-avatar";

afterEach(cleanup);

describe("UserAvatar", () => {
  it("вычисляет инициалы имени и фамилии как в Telegram и запасные из email", () => {
    expect(avatarInitials("Иван Сотрудник")).toBe("ИС");
    expect(avatarInitials("Анна Петрова")).toBe("АП");
    expect(avatarInitials("John Doe")).toBe("JD");
    expect(avatarInitials("Иван")).toBe("И");
    expect(avatarInitials("user:2", "ivan.petrov@acme.local")).toBe("IP");
    expect(avatarInitials(undefined, "employee@acme.local")).toBe("E");
    expect(avatarInitials("user:2")).toBe("?");
    expect(avatarInitials()).toBe("?");
  });

  it("рисует цветной круг с инициалами, если аватар не задан", () => {
    render(<UserAvatar name="Иван Сотрудник" seed="user:2" />);
    const el = screen.getByTestId("user-avatar");
    expect(el.textContent).toBe("ИС");
    expect(el.getAttribute("data-avatar-tone")).toBe(String(avatarToneIndex("user:2")));
    expect(el.querySelector("img")).toBeNull();
  });

  it("показывает изображение по avatarUrl и переключается на инициалы при ошибке загрузки", () => {
    const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    render(<UserAvatar name="Анна Петрова" avatarUrl={dataUrl} seed="user:47" />);
    const el = screen.getByTestId("user-avatar");
    const img = el.querySelector("img");
    expect(img).toBeTruthy();
    expect(img?.getAttribute("src")).toBe(dataUrl);

    fireEvent.error(img!);
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toBe("АП");
  });

  it("игнорирует небезопасные URL аватара и показывает инициалы", () => {
    render(<UserAvatar name="Олег Смирнов" avatarUrl="javascript:alert(1)" seed="user:49" />);
    const el = screen.getByTestId("user-avatar");
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent).toBe("ОС");
  });

  it("Атлас сохраняет портрет, пока готовится ответ", () => {
    const { rerender } = render(<OrchestratorAvatar size="lg" spin />);
    const el = screen.getByTestId("orchestrator-avatar");
    expect(el.querySelector("img")?.getAttribute("src")).toBe("/media/atlas-avatar.webp");
    expect(el.querySelector("img")?.classList.contains("motion-safe:animate-pulse")).toBe(true);
    rerender(<OrchestratorAvatar />);
    expect(el.querySelector("img")?.classList.contains("motion-safe:animate-pulse")).toBe(false);
    expect(el.querySelector("img")?.getAttribute("src")).toBe("/media/atlas-avatar.webp");
  });
});
