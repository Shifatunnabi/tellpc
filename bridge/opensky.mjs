// Loads Opensky's headless modules from vendor/opensky without changing them.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OPENSKY = path.join(ROOT, "vendor", "opensky");
const raw = (file) => require(path.join(OPENSKY, file));
// Every Opensky module that reads commands.js copies its functions when it
// loads, so TellPC's wider app list goes in before anything else loads.
const load = (file) => {
  if (file !== "app/commands.js") widenApps();
  return raw(file);
};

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
// Opensky's "open" accepts a fixed list of apps and tells the AI only those.
// With a resolver, any other name the resolver finds (TellPC: any app in the
// Start menu) is accepted too, and the AI is told it can ask for one.
let appResolver = null;
export function setAppResolver(fn) {
  appResolver = fn;
}
function widenApps() {
  const commands = raw("app/commands.js");
  if (commands.__tellpc) return;
  commands.__tellpc = true;
  const original = commands.validate;
  commands.validate = (steps) => {
    const swapped = [];
    if (Array.isArray(steps))
      for (const s of steps) {
        if (s?.action !== "open" || typeof s.text !== "string" || !appResolver) continue;
        try {
          original([{ action: "open", text: s.text }]);
        } catch {
          const found = appResolver(s.text);
          if (found) {
            swapped.push([s, found]);
            s.text = "notepad"; // a known name, only while Opensky checks the rest
          }
        }
      }
    let result;
    try {
      result = original(steps); // callers use the returned steps
    } finally {
      for (const [s, name] of swapped) s.text = name;
    }
    return result;
  };
  const tell = (o) => {
    for (const v of Object.values(o || {}))
      if (v && typeof v === "object") {
        if (typeof v.description === "string" && v.description.startsWith("Literal typing"))
          v.description += ", or any other installed app by its name (for example PowerPoint or GitHub Desktop)";
        else tell(v);
      }
  };
  tell(commands.tool);
}

export const cli = () => {
  widenApps();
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
