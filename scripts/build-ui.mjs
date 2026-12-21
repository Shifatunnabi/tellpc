// Builds the CSS and copies the font for the desktop window and the phone
// app, from the shared design system in ui/theme.css. The landing page has
// its own build (scripts/build-site.mjs).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tailwind = path.join(root, "node_modules", "@tailwindcss", "cli", "dist", "index.mjs");
const font = path.join(root, "node_modules", "@fontsource-variable", "inter", "files", "inter-latin-wght-normal.woff2");

for (const [input, output] of [
  ["bridge/ui/src/app.css", "bridge/ui/app.css"],
  ["web/src/app.css", "web/app.css"],
]) {
  const fonts = path.join(root, path.dirname(output), "fonts");
  fs.mkdirSync(fonts, { recursive: true });
  fs.copyFileSync(font, path.join(fonts, "inter.woff2"));
  execFileSync(process.execPath, [tailwind, "-i", input, "-o", output, "--minify"], { cwd: root, stdio: "inherit" });
}
// The QR reader the phone app loads when the browser has none of its own
// (Safari on iPhone). Served from our own origin like everything else.
fs.mkdirSync(path.join(root, "web", "vendor"), { recursive: true });
fs.copyFileSync(path.join(root, "node_modules", "jsqr", "dist", "jsQR.js"), path.join(root, "web", "vendor", "jsQR.js"));
console.log("Desktop and phone styles built");
