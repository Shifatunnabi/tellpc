// Loads Opensky's headless modules from vendor/opensky without changing them.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OPENSKY = path.join(ROOT, "vendor", "opensky");
const load = (file) => require(path.join(OPENSKY, file));

// TellPC reaches into Opensky's internals, so it only runs on the version in
// opensky.lock.json. A different version could fail halfway through a task,
// so the bridge refuses to start instead. Run `npm run setup` to fix it.
export function checkVersion() {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "opensky.lock.json"), "utf8"));
  let installed;
  try {
    installed = JSON.parse(fs.readFileSync(path.join(OPENSKY, "package.json"), "utf8")).version;
  } catch {
    throw Error("Opensky isn't set up. Run `npm run setup` in the TellPC folder.");
  }
  if (installed !== lock.version)
    throw Error(
      `TellPC is built for Opensky ${lock.version}, but vendor/opensky has ${installed}. Run \`npm run setup\`.`,
    );
  return lock;
}

// Opensky's CLI reviews every click and keystroke: it records a picture of
// each target, then needs an exact match after moving there. Hover effects,
// blinking carets and live video never match, so ordinary steps fail with
// "The target changed". The desktop app instead asks "only when it matters".
// cli.js reads needsReview from controls/guard.js once, when it loads, so the
// bridge can supply its own rule before that. `reviewRule` gets Opensky's
// original rule and decides. Load cli.js only through this function.
let reviewRule = (step, original) => original(step);
export function setReviewRule(rule) {
  reviewRule = rule;
}
export const cli = () => {
  const guard = load("app/controls/guard.js");
  if (!guard.__tellpc) {
    const original = guard.needsReview;
    guard.needsReview = (step) => reviewRule(step, original);
    guard.__tellpc = true;
  }
  return load("app/headless/cli.js");
};
export const approve = () => load("app/headless/approve.js");
export const capture = () => load("app/headless/capture.js");
export const runner = () => load("app/headless/runner.js");
export const open = () => load("app/headless/open.js");
export const cost = () => load("app/controls/cost.js");
export const codex = () => load("app/codex.js");
export const connector = () => load("app/connector.js");
// From the app's own dependencies, so the installer bundles it.
export const koffi = () => require("koffi");
