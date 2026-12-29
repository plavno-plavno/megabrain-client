import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type Lenis from "lenis";

interface MockLenisInstance {
  wrapper: HTMLElement;
  time: number;
  velocity: number;
  targetScroll: number;
  animatedScroll: number;
  isScrolling: boolean | "smooth" | "native";
  scrollListeners: Set<() => void>;
  destroyed: boolean;
  rafCalls: number;
  raf: (time: number) => void;
  scrollTo: (target: number) => void;
  on: (event: string, cb: () => void) => () => void;
  destroy: () => void;
}

const instances: MockLenisInstance[] = [];

vi.mock("lenis", () => {
  class FakeLenis implements MockLenisInstance {
    wrapper: HTMLElement;
    time = 0;
    velocity = 0;
    targetScroll = 0;
    animatedScroll = 0;
    isScrolling: boolean | "smooth" | "native" = false;
    scrollListeners = new Set<() => void>();
    destroyed = false;
    rafCalls = 0;

    constructor(opts: { wrapper: HTMLElement }) {
      this.wrapper = opts.wrapper;
      instances.push(this);
    }

    raf(time: number) {
      this.rafCalls += 1;
      this.time = time;
      const diff = this.targetScroll - this.animatedScroll;
      if (Math.abs(diff) < 0.5) {
        this.animatedScroll = this.targetScroll;
        this.velocity = 0;
        this.isScrolling = false;
        return;
      }
      const step = diff * 0.5;
      this.animatedScroll += step;
      this.velocity = step;
      this.isScrolling = "smooth";
      if (Math.abs(this.targetScroll - this.animatedScroll) < 0.5 && Math.abs(this.velocity) < 0.01) {
        this.animatedScroll = this.targetScroll;
        this.velocity = 0;
        this.isScrolling = false;
      }
    }

    scrollTo(target: number) {
      this.targetScroll = target;
      this.velocity = (target - this.animatedScroll) * 0.5;
      this.isScrolling = "smooth";
    }

    on(_event: string, cb: () => void) {
      this.scrollListeners.add(cb);
      return () => {
        this.scrollListeners.delete(cb);
      };
    }

    destroy() {
      this.destroyed = true;
      this.scrollListeners.clear();
    }
  }
  return { default: FakeLenis };
});

import { useSmoothScroll } from "./smooth-scroll";

function TestScroller({ onRef }: { onRef?: (lenis: Lenis | null) => void }) {
  const { ref, lenis } = useSmoothScroll<HTMLDivElement>();
  return (
    <div
      ref={(node) => {
        (ref as { current: HTMLDivElement | null }).current = node;
        if (node) queueMicrotask(() => onRef?.(lenis.current));
      }}
      data-testid="scroller"
    >
      <div>content</div>
    </div>
  );
}

describe("useSmoothScroll", () => {
  let rafQueue: Map<number, FrameRequestCallback>;
  let nextRafId = 1;
  let rafSpy: ReturnType<typeof vi.fn>;
  let cancelSpy: ReturnType<typeof vi.fn>;
  let reducedMotion = false;

  const flushFrame = (time: number) => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(time);
  };

  beforeEach(() => {
    instances.length = 0;
    rafQueue = new Map();
    nextRafId = 1;
    reducedMotion = false;
    rafSpy = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    cancelSpy = vi.fn((id: number) => {
      rafQueue.delete(id);
    });
    vi.stubGlobal("requestAnimationFrame", rafSpy);
    vi.stubGlobal("cancelAnimationFrame", cancelSpy);
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes("prefers-reduced-motion") ? reducedMotion : false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("client-runtime-efficiency: Остановка цикла requestAnimationFrame после затухания прокрутки", () => {
    render(<TestScroller />);
    expect(instances).toHaveLength(1);
    const inst = instances[0]!;

    // Idle mount schedules 0 RAF frames.
    expect(rafSpy).toHaveBeenCalledTimes(0);
    expect(rafQueue.size).toBe(0);

    // Programmatic scrollTo starts the loop and runs until velocity < 0.01 and target reached.
    inst.scrollTo(120);
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(rafQueue.size).toBe(1);

    let t = 16;
    let steps = 0;
    while (rafQueue.size > 0 && steps < 40) {
      flushFrame(t);
      t += 16;
      steps += 1;
    }

    expect(steps).toBeGreaterThan(1);
    expect(steps).toBeLessThan(40);
    expect(rafQueue.size).toBe(0);
    expect(Math.abs(inst.velocity)).toBeLessThan(0.01);
    expect(inst.animatedScroll).toBe(120);

    // Hiding the document mid-scroll immediately cancels any active RAF.
    inst.scrollTo(500);
    expect(rafQueue.size).toBe(1);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(cancelSpy).toHaveBeenCalled();
    expect(rafQueue.size).toBe(0);
  });

  it("client-runtime-efficiency: Возобновление плавной прокрутки при новом событии колеса мыши", () => {
    const { getByTestId } = render(<TestScroller />);
    const scroller = getByTestId("scroller");
    const inst = instances[0]!;

    // Initially completely idle.
    expect(rafSpy).toHaveBeenCalledTimes(0);

    // Simulate wheel scroll updating Lenis target & velocity.
    inst.targetScroll = 80;
    inst.velocity = 40;
    inst.isScrolling = "smooth";
    fireEvent.wheel(scroller, { deltaY: 80 });
    expect(rafSpy).toHaveBeenCalledTimes(1);
    expect(rafQueue.size).toBe(1);

    let t = 16;
    let steps = 0;
    while (rafQueue.size > 0 && steps < 40) {
      flushFrame(t);
      t += 16;
      steps += 1;
    }
    expect(steps).toBeGreaterThan(1);
    expect(rafQueue.size).toBe(0);
    const countAfterFirst = rafSpy.mock.calls.length;

    // A second wheel event after idle wakes the RAF loop again and stops after settling.
    inst.targetScroll = 200;
    inst.velocity = 60;
    inst.isScrolling = "smooth";
    fireEvent.wheel(scroller, { deltaY: 120 });
    expect(rafSpy.mock.calls.length).toBe(countAfterFirst + 1);
    expect(rafQueue.size).toBe(1);

    while (rafQueue.size > 0 && steps < 80) {
      flushFrame(t);
      t += 16;
      steps += 1;
    }
    expect(rafQueue.size).toBe(0);
    expect(inst.animatedScroll).toBe(200);
  });

  it("не запускает Lenis и RAF при prefers-reduced-motion: reduce", () => {
    reducedMotion = true;
    const { getByTestId } = render(<TestScroller />);
    expect(instances).toHaveLength(0);
    fireEvent.wheel(getByTestId("scroller"), { deltaY: 100 });
    expect(rafSpy).toHaveBeenCalledTimes(0);
  });
});
