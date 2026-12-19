// Every outside link on the page, in one place. Leave one empty to keep its
// buttons pointing at the Download section (GitHub buttons hide instead).
const LINKS = {
  github: "https://github.com/Shifatunnabi/tellpc",
  // Set to "https://github.com/Shifatunnabi/tellpc/releases/latest" once the first installer is released.
  download: "",
  webapp: "/app/", // the phone app, served by the same relay as this page
};

for (const a of document.querySelectorAll("[data-link]")) {
  const url = LINKS[a.dataset.link];
  if (url) {
    a.href = url;
    if (a.dataset.link === "github") a.rel = "noopener";
  } else if (a.dataset.link === "github") {
    a.hidden = true;
  }
}

document.getElementById("year").textContent = new Date().getFullYear();
