/* global performance, document, requestAnimationFrame, HTMLTextAreaElement, Event, setTimeout, console */
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

// Measure the first frame with the expected DOM text separately from the server echo.
export async function runSpaceBenchmark(page, mode) {
  console.log("operation, samples, p50 ms, p95 ms");
  const metrics = {};
  const capture = (label, t) => {
    (metrics[label] ??= []).push(t);
  };
  const open = async (label) => {
    const t = await page.evaluate(async () => {
      const t = performance.now();
      document.querySelector('[data-testid="space-nav-item"]').click();
      while (performance.now() - t < 3000 && !document.querySelector('[data-testid="thread-column"]')?.innerText.includes("Замер открытия"))
        await new Promise((r) => requestAnimationFrame(r));
      return performance.now() - t;
    });
    assert(t < 3000, "thread did not appear");
    capture(label, t);
  };
  await open("cold");
  for (let i = 0; i < 20; i++) {
    if (mode === "cold") {
      if (i === 0) continue;
      await page.reload();
      await page.getByTestId("space-nav-item").first().waitFor();
      await open("cold");
      continue;
    }
    await page.getByTestId("nav-tasks").click();
    await page.getByTestId("thread-input").waitFor({ state: "detached" });
    if (mode === "hover") {
      await page.mouse.move(800, 600);
      await page.getByTestId("space-nav-item").first().hover();
      await sleep(240);
    }
    await open("warm");
    await page.getByTestId("thread-input").waitFor();
    const v = await page.evaluate(
      async (text) => {
        const t = performance.now();
        const input = document.querySelector('[data-testid="thread-input"]');
        const native = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        native.call(input, text);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 12));
        const started = performance.now();
        document.querySelector('[data-testid="thread-send"]').click();
        while (performance.now() - t < 3000 && !document.querySelector('[data-testid="thread-column"]').innerText.includes(text))
          await new Promise((r) => requestAnimationFrame(r));
        return performance.now() - started;
      },
      "bench-" + (i + 100),
    );
    assert(v < 3000, "local message did not appear");
    capture("local", v);
    await page.waitForFunction((n) => performance.getEntriesByName("meridian.space.echo").length >= n, i + 1);
    capture("echo", await page.evaluate(() => performance.getEntriesByName("meridian.space.echo").at(-1).duration));
    assert.equal(
      await page
        .getByTestId("thread-column")
        .getByText("bench-" + (i + 100), { exact: true })
        .count(),
      1,
    );
  }
  for (const [k, v] of Object.entries(metrics)) {
    v.sort((a, b) => a - b);
    console.log(k, v.length, ...[0.5, 0.95].map((p) => v[Math.ceil(p * v.length) - 1].toFixed(1)));
  }
}
