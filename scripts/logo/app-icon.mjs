// Package the same mask and brand color as the renderer into a native desktop icon.
// Run with node scripts/logo/app-icon.mjs after changing the brand mark.
import { chromium } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const media = new URL("../../renderer/public/media/", import.meta.url);
const mask = await readFile(new URL("logo-mask.png", media));
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  await page.setContent(`<style>
    body { margin: 0; }
    main { position: absolute; inset: 4%; border-radius: 23%; background: #6945da; }
    div { position: absolute; inset: 13%; background: white;
          mask: url(data:image/png;base64,${mask.toString("base64")}) center / contain no-repeat; }
  </style><main><div></div></main>`);
  await page.screenshot({ path: fileURLToPath(new URL("meridian-icon.png", media)), omitBackground: true });
} finally {
  await browser.close();
}
