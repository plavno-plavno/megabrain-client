/* global document, window, matchMedia, innerHeight, IntersectionObserver, Node, location */
const video = document.querySelector("video");
const play = document.querySelector(".play");
const error = document.querySelector(".failure");
const chapters = [...document.querySelectorAll("[data-at]")];
const motion = !matchMedia("(prefers-reduced-motion: reduce)").matches;
function nativeControls() {
  play.hidden = true;
  video.controls = true;
}
function failure() {
  nativeControls();
  error.hidden = false;
}
function start() {
  nativeControls();
  video.play().catch(() => {
    if (video.error) failure();
  });
}
if (video.error) failure();
else {
  video.controls = false;
  play.hidden = false;
}
play.addEventListener("click", () => {
  start();
  video.focus({ preventScroll: true });
});
video.addEventListener("click", () => {
  if (!video.controls) start();
});
video.addEventListener("error", failure);
video.addEventListener("play", nativeControls);
function progress() {
  let active = chapters[0];
  for (const item of chapters) if (video.currentTime >= Number(item.dataset.at)) active = item;
  for (const item of chapters) {
    if (item === active) item.setAttribute("aria-current", "time");
    else item.removeAttribute("aria-current");
  }
}
video.addEventListener("timeupdate", progress);
progress();
for (const item of chapters)
  item.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    video.currentTime = Number(item.dataset.at);
    start();
    const rect = video.getBoundingClientRect();
    if (rect.top < 0 || rect.bottom > innerHeight) video.scrollIntoView({ behavior: motion ? "smooth" : "instant", block: "center" });
  });
if (motion && "IntersectionObserver" in window) {
  const heading = document.querySelector("#files h2");
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries)
        if (entry.isIntersecting) {
          entry.target.classList.remove("waiting");
          observer.unobserve(entry.target);
        }
    },
    { rootMargin: "0px 0px -8% 0px" },
  );
  let index = 0;
  for (const node of [...heading.childNodes])
    if (node.nodeType === Node.TEXT_NODE) {
      const fragment = document.createDocumentFragment();
      for (const word of node.textContent.split(" ")) {
        const span = document.createElement("span");
        span.textContent = word;
        span.className = "waiting";
        span.style.transitionDelay = index++ * 65 + "ms";
        fragment.append(span, " ");
        observer.observe(span);
      }
      node.replaceWith(fragment);
    }
}

function updateLocation() {
  const active = location.hash === "#files" ? "#files" : "#player";
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("hashchange", updateLocation);
updateLocation();
