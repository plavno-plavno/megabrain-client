import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { SpringLogo } from "./spring-logo";
import { VideoWordmark } from "./wordmark";

describe("SpringLogo & VideoWordmark", () => {
  let reducedMotion = false;
  let playSpy: ReturnType<typeof vi.fn>;
  let pauseSpy: ReturnType<typeof vi.fn>;
  let ioCallbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];

  beforeEach(() => {
    reducedMotion = false;
    ioCallbacks = [];
    playSpy = vi.fn(() => Promise.resolve());
    pauseSpy = vi.fn();

    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      writable: true,
      value: playSpy,
    });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", {
      configurable: true,
      writable: true,
      value: pauseSpy,
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    Object.defineProperty(document, "hidden", { configurable: true, value: false });

    class MockIntersectionObserver {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        ioCallbacks.push(cb);
      }
      observe = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([false, true])("uses the spiral as the final glyph (compact=%s)", (compact) => {
    const { container } = render(<VideoWordmark compact={compact} />);
    const mark = container.querySelector('[aria-label="Meridian0"]')!;
    expect(mark.textContent).toBe("Meridian");
    expect(mark.getAttribute("dir")).toBe("ltr");
    expect(mark.querySelectorAll(".spring-logo")).toHaveLength(1);
    expect(mark.querySelector(".wordmark-zero:last-child > .spring-logo")).not.toBeNull();
    expect(mark.querySelectorAll(".fly-letter")).toHaveLength(compact ? 0 : 9);
  });

  it("client-runtime-efficiency: Отсутствие постоянного декодирования MP4 в сайдбаре и пауза видео при скрытии", () => {
    // 1. Compact sidebar: zero <video> elements, static CSS gradient, zero inline style="...".
    const compactRender = render(
      <div>
        <SpringLogo compact className="h-7 w-7" />
        <VideoWordmark compact />
      </div>,
    );
    expect(compactRender.container.querySelectorAll("video")).toHaveLength(0);
    expect(compactRender.container.querySelectorAll(".brand-wave-static-compact")).toHaveLength(2);
    expect(compactRender.container.querySelectorAll("[style]")).toHaveLength(0);
    compactRender.unmount();

    // 2. Full login screen: video pauses on visibilitychange (document.hidden = true) and IntersectionObserver.
    const fullRender = render(
      <div>
        <SpringLogo className="h-16 w-16" />
        <VideoWordmark />
      </div>,
    );
    expect(fullRender.container.querySelectorAll("video")).toHaveLength(2);
    expect(fullRender.container.querySelectorAll("[style]")).toHaveLength(0);
    expect(playSpy).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(pauseSpy).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(playSpy).toHaveBeenCalledTimes(4);

    // IntersectionObserver leaving viewport pauses playback; re-entering resumes.
    for (const cb of ioCallbacks) cb([{ isIntersecting: false }]);
    expect(pauseSpy).toHaveBeenCalledTimes(4);
    for (const cb of ioCallbacks) cb([{ isIntersecting: true }]);
    expect(playSpy).toHaveBeenCalledTimes(6);
    fullRender.unmount();

    // 3. prefers-reduced-motion: reduce omits <video> even on the full login screen.
    reducedMotion = true;
    const reducedRender = render(
      <div>
        <SpringLogo className="h-16 w-16" />
        <VideoWordmark />
      </div>,
    );
    expect(reducedRender.container.querySelectorAll("video")).toHaveLength(0);
    expect(reducedRender.container.querySelectorAll(".brand-wave-static")).toHaveLength(2);
    expect(reducedRender.container.querySelectorAll("[style]")).toHaveLength(0);
  });
});
