// Every outside link on the page, in one place. Fill these in when the
// GitHub repository, the release and the hosted phone app exist. Until then,
// download links point to the Download section.
const LINKS = {
  github: "", // e.g. "https://github.com/<you>/hither"
  download: "", // e.g. "https://github.com/<you>/hither/releases/latest"
  webapp: "", // e.g. "https://app.hither.app"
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
