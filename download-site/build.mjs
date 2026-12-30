import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const out = resolve(process.argv[2] || "dist/download-site");
process.chdir(import.meta.dirname);
const read = (file) => readFileSync(file, "utf8");
const releases = JSON.parse(read("releases.json"));
const { version } = JSON.parse(read("../package.json"));
if (releases[0].version !== version || new Set(releases.map((r) => r.version)).size !== releases.length)
  throw Error("Add a unique release note for the current client version before publishing");
const assets = "meridian-" + version;
mkdirSync(join(out, assets), { recursive: true });
for (const file of ["manrope-cyrillic-wght-normal.woff2", "manrope-latin-wght-normal.woff2", "manrope-license.txt", "site.css", "site.js"])
  copyFileSync(file, join(out, assets, file));
for (const file of ["meridian-icon.png", "logo-mask.png", "noli-wave.webp", "noli-notices.webp"]) copyFileSync(join("../renderer/public/media", file), join(out, assets, file));
const demo = join("demo", "retail");
mkdirSync(join(out, demo), { recursive: true });
for (const file of ["index.html", "retail.css", "retail.js", "icon.png", "cover.jpg", "meridian-retail.mp4", "stock.xlsx", "offer.docx", "offer.pdf"])
  copyFileSync(join(demo, file), join(out, demo, file));
for (const file of ["manrope-cyrillic-wght-normal.woff2", "manrope-latin-wght-normal.woff2", "manrope-license.txt"])
  copyFileSync(file, join(out, demo, file));

const teamDemo = join("demo", "team");
mkdirSync(join(out, teamDemo), { recursive: true });
for (const file of ["index.html", "cover.jpg", "meridian-team.mp4", "shipment.zip", "reconciliation.xlsx", "rules.txt"])
  copyFileSync(join(teamDemo, file), join(out, teamDemo, file));

const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const dateFormat = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const history = releases
  .map(({ version: v, date, title, changes }, i) => {
    if (!/^\d+\.\d+\.\d+$/.test(v)) throw Error("Invalid version");
    return `<details class="release" id="v${v}" ${i === 0 ? "open" : ""}>
    <summary><span class="number">${v}</span><span class="headline">${escape(title)}</span>
    <time datetime="${date}">${dateFormat.format(new Date(date))}</time><span class="plus" aria-hidden="true"></span></summary>
    <div class="notes"><ul>${changes.map((line) => "<li>" + escape(line) + "</li>").join("")}</ul>
    <a href="#v${v}" aria-label="Ссылка на версию ${v}">Ссылка на выпуск <span aria-hidden="true">↗</span></a></div>
  </details>`;
  })
  .join("\n");
const builds = [
  ["win", "Windows", "Intel и AMD · x64", "x64.exe", "EXE"],
  ["apple", "macOS", "Apple Silicon · M1 и новее", "arm64.zip", "ZIP"],
  ["mac", "macOS", "Intel", "x64.zip", "ZIP"],
  ["deb", "Linux", "Ubuntu и Debian · x64", "amd64.deb", "DEB"],
  ["linux", "Linux", "Универсальная сборка · x64", "x86_64.AppImage", "AppImage"],
]
  .map(([id, os, chip, suffix, type]) => {
    const file = "Meridian-" + version + "-" + suffix;
    const size = Math.round(statSync(join(out, "downloads", file)).size / 1e6);
    return `<li><a id="${id}" class="build" href="/downloads/${file}" download data-title="${os}" data-size="${type} · ${size} МБ">
    <strong><svg aria-hidden="true" class="os"><use href="#os-${os}"/></svg>${os}</strong><span>${chip}</span><small>${type} · ${size} МБ</small><svg aria-label="Скачать"><use href="#arrow"/></svg></a></li>`;
  })
  .join("\n");
writeFileSync(join(out, "index.html"), read("template.html").replaceAll("@assets", assets).replaceAll("@version", version).replace("@builds", builds).replace("@history", history));
