// Builds .worker-assets, the folder Cloudflare serves as static files. The
// layout matches what relay/server.mjs serves:
//   /          the landing page (site/)
//   /app/      the phone app (web/)
//   /shared/   the code the phone app imports (shared/)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, ".worker-assets");
// Tailwind CSS, GSAP and the font are generated into site/ first.
execFileSync(process.execPath, [path.join(root, "scripts", "build-site.mjs")], { stdio: "inherit" });
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, "site"), out, { recursive: true });
fs.cpSync(path.join(root, "web"), path.join(out, "app"), { recursive: true });
fs.cpSync(path.join(root, "shared"), path.join(out, "shared"), { recursive: true });
console.log("Landing page, phone app and shared code copied to .worker-assets");
