// Copies the phone app and the shared code it imports into .worker-assets,
// the folder Cloudflare serves as static files. The layout matches what
// relay/server.mjs serves: web/ at the root, shared/ under /shared/.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, ".worker-assets");
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, "web"), out, { recursive: true });
fs.cpSync(path.join(root, "shared"), path.join(out, "shared"), { recursive: true });
console.log("Phone app copied to .worker-assets");
