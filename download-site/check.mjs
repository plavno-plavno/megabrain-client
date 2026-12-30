import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const versions = JSON.parse(readFileSync(new URL("releases.json", import.meta.url), "utf8"));
const url = process.argv[2]?.replace(/\/$/, "") || "http://127.0.0.1:42801";
(async () => {
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    for (const [width, ua] of [
      [1280, "Linux x86_64"],
      [390, "iPhone Mobile"],
      [320, "Android Mobile"],
      [768, "Windows NT 10.0"],
      [1024, "Macintosh"],
    ]) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, userAgent: "Mozilla/5.0 (" + ua + ")", reducedMotion: width === 320 ? "reduce" : "no-preference" });
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      page.on("response", (r) => {
        if (r.status() >= 400) errors.push(r.url());
      });
      await page.goto(url);

      const cta = await page.locator("#download").getAttribute("href");
      console.log(width, cta, errors);
      assert.equal(await page.locator(".build").count(), 5);
      assert.deepEqual(await page.locator(".build .os use").evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href"))), [
        "#os-Windows",
        "#os-macOS",
        "#os-macOS",
        "#os-Linux",
        "#os-Linux",
      ]);
      const platform = { 1280: "Linux", 768: "Windows", 1024: "macOS" }[width];
      if (platform) assert.equal(await page.locator("#download .os use").getAttribute("href"), "#os-" + platform);
      assert.equal(await page.locator(".release").count(), versions.length);
      assert.equal(await page.locator("html").evaluate((el) => el.scrollWidth), width);
      assert.equal(await page.locator("#noli img").evaluate((i) => i.getAnimations().length), width === 320 ? 0 : 1);
      if (width === 1280) assert(cta.endsWith(".AppImage"));
      if (width === 768) assert(cta.endsWith(".exe"));
      for (let i = 0; i < 5; i++) {
        await page.locator("#noli").click();
        await page.locator("#noli img").evaluate((i) => i.decode());
      }
      await page.locator("#toggle").click();
      assert.equal(await page.locator(".release[open]").count(), versions.length);
      await page.locator("#toggle").click();
      assert.equal(await page.locator(".release[open]").count(), 0);
      await page.goto(url + "/#v0.1.4");
      await page.locator('[id="v0.1.4"][open]').waitFor();
      assert(await page.locator('[id="v0.1.4"]').evaluate((r) => r.open));
      const macGuide = page.locator("#mac-guide");
      assert.equal(await macGuide.isVisible(), platform === "macOS");
      await (platform === "macOS" ? macGuide : page.locator('#builds a[href="#mac-help"]')).click();
      await page.locator("#mac-help[open]").waitFor();
      assert.equal(await page.locator("#mac-help ol li").count(), 4);
      assert.equal(await page.locator("html").evaluate((el) => el.scrollWidth), width);
      if (platform === "macOS") {
        await page.reload();
        await page.locator("#mac-help[open]").waitFor();
        await page.locator('#mac-help a[href="#checksum"]').click();
        await page.locator("#checksum[open]").waitFor();
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
