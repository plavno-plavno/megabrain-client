const select = (selector) => document.querySelector(selector);
const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const target = mobile ? null : /Windows/.test(navigator.userAgent) ? select("#win") : /Linux x86_64/.test(navigator.userAgent) ? select("#linux") : null;
const cta = select("#download");
const platform = target || (!mobile && /Macintosh/.test(navigator.userAgent) ? select("#apple") : null);
if (platform) {
  cta.querySelector("svg").replaceWith(platform.querySelector(".os").cloneNode(true));
}
if (target) {
  cta.href = target.href;
  cta.download = "";
  cta.querySelector("span").textContent = "Скачать для " + target.dataset.title;
  select("#hint").textContent = target.dataset.size + " · x64";
  select("#other").hidden = false;
} else if (mobile) {
  select("#hint").textContent = "Для установки откройте страницу на компьютере";
} else if (/Macintosh/.test(navigator.userAgent)) {
  select("#download span").textContent = "Выбрать версию для Mac";
  select("#hint").textContent = "Apple Silicon или Intel";
  select("#mac-guide").hidden = false;
}
const releases = [...document.querySelectorAll(".release")];
const toggle = select("#toggle");
const allOpen = () => releases.every((r) => r.open);
function sync() {
  toggle.textContent = allOpen() ? "Свернуть все" : "Развернуть все";
}
releases.forEach((r) => r.addEventListener("toggle", sync));
toggle.hidden = false;
toggle.addEventListener("click", () => {
  const next = !allOpen();
  releases.forEach((r) => {
    r.open = next;
  });
  sync();
});
function openLink() {
  const el = document.getElementById(location.hash.slice(1));
  if (el instanceof HTMLDetailsElement) {
    el.open = true;
    el.scrollIntoView({ block: "start", behavior: "instant" });
  }
  for (const a of document.querySelectorAll("nav a")) {
    const current = el?.closest("section");
    if (current && a.hash === "#" + current.id) a.setAttribute("aria-current", "location");
    else a.removeAttribute("aria-current");
  }
}
window.addEventListener("hashchange", openLink);
openLink();
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const noli = select("#noli");
const image = noli.querySelector("img");
const wave = image.src;
const stories = new URL("noli-notices.webp", wave).href;
const poses = [
  ["Привет, я Нолик!", [0, 1, 2, 3, 2, 3, 2, 3, 2], 2],
  ["Вам приглашение!", [0, 0, 1, 2, 3, 2, 3, 2], 2],
  ["Ловлю сообщения!", [0, 0, 1, 2, 2, 3], 3],
  ["Получилось!", [0, 0, 1, 2, 3], 2],
  ["Поехали!", [0, 0, 1, 1, 2, 3], 2],
];
let scene = 0;
let playing;
function animate() {
  const [caption, frames, still] = poses[scene];
  select(".bubble").textContent = caption;
  playing?.cancel();
  image.src = scene === 0 ? wave : stories;
  const transform = (frame) => "translate(" + -25 * frame + "%," + -25 * Math.max(scene - 1, 0) + "%)";
  image.style.transform = transform(still);
  if (!motion.matches)
    playing = image.animate(
      frames.map((i) => ({ transform: transform(i), easing: "step-end" })),
      { duration: 1650, fill: "forwards" },
    );
}
noli.addEventListener("click", () => {
  scene = (scene + 1) % poses.length;
  animate();
});
motion.addEventListener("change", animate);
animate();
if (!motion.matches && "IntersectionObserver" in window) {
  const tagline = select(".tagline");
  const lines = tagline.innerText.split("\n");
  tagline.replaceChildren();
  lines.forEach((line, i) => {
    if (i) tagline.append(document.createElement("br"));
    for (const word of line.split(" ")) {
      const span = document.createElement("span");
      span.textContent = word;
      span.style.opacity = ".4";
      tagline.append(span, " ");
    }
  });
  const observer = new IntersectionObserver((entries) => {
    if (!entries[0].isIntersecting) return;
    tagline.querySelectorAll("span").forEach((s, i) => setTimeout(() => (s.style.opacity = "1"), motion.matches ? 0 : i * 90));
    observer.disconnect();
  });
  observer.observe(tagline);
}
// An invitation to play again if the first wave happened before the tab became visible.
noli.addEventListener("pointerenter", (e) => {
  if (e.pointerType === "mouse" && playing?.playState === "finished") animate();
});
document.addEventListener("click", (e) => {
  const link = e.target.closest("a");
  if (link?.hash && link.hash === location.hash && !link.download) openLink();
});
