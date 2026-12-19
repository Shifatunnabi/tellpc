// Fetches the exact Opensky version TellPC is built and tested against
// (opensky.lock.json) into vendor/opensky, and installs its dependencies
// without running install scripts. Run: npm run setup
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(fs.readFileSync(path.join(root, "opensky.lock.json"), "utf8"));
const target = path.join(root, "vendor", "opensky");
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
const read = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();

if (!fs.existsSync(path.join(target, ".git"))) {
  console.log(`Cloning Opensky ${lock.tag}…`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  run("git", ["clone", "--depth", "1", "--branch", lock.tag, lock.repository, target]);
} else {
  console.log(`Updating vendor/opensky to ${lock.tag}…`);
  run("git", ["fetch", "--depth", "1", "origin", "tag", lock.tag], target);
  run("git", ["checkout", "--detach", lock.tag], target);
}

const commit = read("git", ["rev-parse", "HEAD"], target);
if (!commit.startsWith(lock.commit))
  throw Error(`vendor/opensky is at ${commit.slice(0, 7)}, but opensky.lock.json expects ${lock.commit}. The tag may have moved.`);

console.log("Installing Opensky's dependencies (no install scripts)…");
run("node", ["scripts/check-lockfile.js"], target);
run("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], target);
console.log(`Opensky ${lock.version} (${commit.slice(0, 7)}) is ready in vendor/opensky.`);
