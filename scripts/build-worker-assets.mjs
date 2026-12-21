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
execFileSync(process.execPath, [path.join(root, "scripts", "build-ui.mjs")], { stdio: "inherit" });
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, "site"), out, { recursive: true });
fs.cpSync(path.join(root, "web"), path.join(out, "app"), { recursive: true });
fs.cpSync(path.join(root, "shared"), path.join(out, "shared"), { recursive: true });
// Security headers for the static files, applied by Cloudflare without
// running the Worker. Same policy as SECURITY_HEADERS in cloudflare/worker.mjs.
fs.writeFileSync(
  path.join(out, "_headers"),
  `/*
  Content-Security-Policy: default-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Cross-Origin-Opener-Policy: same-origin
  Permissions-Policy: camera=(self), geolocation=(), microphone=(self)
  Cache-Control: no-cache
`,
);
console.log("Landing page, phone app and shared code copied to .worker-assets");
