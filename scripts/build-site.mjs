// Builds the landing page's generated files into site/:
//   site/tailwind.css            from site/src/input.css (Tailwind v4)
//   site/vendor/gsap*.js         GSAP and ScrollTrigger, served from our own origin
//   site/fonts/inter.woff2       Inter, served from our own origin
// Everything is self-hosted so the page works under the relay's strict CSP.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const site = path.join(root, "site");
const nm = path.join(root, "node_modules");
fs.mkdirSync(path.join(site, "vendor"), { recursive: true });
fs.mkdirSync(path.join(site, "fonts"), { recursive: true });
fs.copyFileSync(path.join(nm, "gsap/dist/gsap.min.js"), path.join(site, "vendor/gsap.min.js"));
fs.copyFileSync(path.join(nm, "gsap/dist/ScrollTrigger.min.js"), path.join(site, "vendor/ScrollTrigger.min.js"));
fs.copyFileSync(
  path.join(nm, "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"),
  path.join(site, "fonts/inter.woff2"),
);
execFileSync(
  process.execPath,
  [path.join(nm, "@tailwindcss/cli/dist/index.mjs"), "-i", "site/src/input.css", "-o", "site/tailwind.css", "--minify"],
  { cwd: root, stdio: "inherit" },
);
console.log("Landing page built");
