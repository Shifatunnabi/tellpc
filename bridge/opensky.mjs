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
// Every key TellPC can press on Windows, by virtual-key code. Opensky's own
// driver knows letters, digits, arrows and a few named keys; TellPC sends the
// rest (F-keys, media keys, the Windows key alone...) through the same
// driver's key(), so Opensky's focus and target checks still apply.
const VK = {
  ctrl: 17, primary: 17, shift: 16, alt: 18, meta: 91,
  enter: 13, tab: 9, space: 32, escape: 27, backspace: 8, delete: 46, insert: 45,
  left: 37, up: 38, right: 39, down: 40, home: 36, end: 35, pageup: 33, pagedown: 34,
  capslock: 20, numlock: 144, scrolllock: 145, pause: 19, printscreen: 44, menu: 93,
  volumemute: 173, volumedown: 174, volumeup: 175,
  medianext: 176, mediaprevious: 177, mediastop: 178, mediaplaypause: 179,
  ";": 186, "=": 187, ",": 188, "-": 189, ".": 190, "/": 191, "`": 192, "[": 219, "\\": 220, "]": 221, "'": 222,
};
for (let i = 0; i < 26; i++) VK[String.fromCharCode(97 + i)] = 65 + i;
for (let i = 0; i < 10; i++) VK[i] = 48 + i;
for (let i = 1; i <= 24; i++) VK["f" + i] = 111 + i;
const KEY_ALIAS = {
  win: "meta", windows: "meta", super: "meta", cmd: "primary", command: "primary", control: "ctrl", option: "alt",
  return: "enter", esc: "escape", del: "delete", ins: "insert", prtsc: "printscreen", printscr: "printscreen",
  "print screen": "printscreen", caps: "capslock", "caps lock": "capslock", apps: "menu", contextmenu: "menu",
  mute: "volumemute", "volume mute": "volumemute", "volume up": "volumeup", "volume down": "volumedown",
  playpause: "mediaplaypause", "play pause": "mediaplaypause", "next track": "medianext", "previous track": "mediaprevious",
  pgup: "pageup", pgdn: "pagedown", "page up": "pageup", "page down": "pagedown", spacebar: "space",
  arrowleft: "left", arrowright: "right", arrowup: "up", arrowdown: "down",
};
const MODIFIERS = new Set(["ctrl", "primary", "shift", "alt", "meta"]);
// "Win", "ctrl+shift+esc", "F5", "meta": a normalized chord TellPC can send, or null.
export function tellpcChord(text) {
  const parts = String(text).toLowerCase().trim().split(/\s*\+\s*/).map((k) => KEY_ALIAS[k] || k);
  if (!parts.length || parts.length > 5 || parts.some((k) => !Object.hasOwn(VK, k))) return null;
  // Every key but the last must be a modifier; the last may be one too ("meta").
  if (parts.slice(0, -1).some((k) => !MODIFIERS.has(k))) return null;
  return parts.join("+");
}
// Lets a driver press any chord tellpcChord() accepts. Opensky's own press()
// handles what it knows; TellPC presses the rest with the driver's key().
export function widenKeys(driver) {
  if (!driver || driver.__tellpc || typeof driver.key !== "function") return driver;
  const original = driver.press.bind(driver);
  driver.press = (value) => {
    try {
      return original(value);
    } catch (e) {
      const chord = tellpcChord(value);
      if (!chord || !/Unsupported shortcut/.test(e.message)) throw e;
      const held = [];
      try {
        for (const k of chord.split("+")) {
          driver.key(VK[k], true, 0);
          held.unshift(k);
        }
      } finally {
        for (const k of held) driver.key(VK[k], false, 0);
      }
    }
  };
  driver.__tellpc = true;
  return driver;
}

function widenApps() {
  if (process.platform !== "win32" && !appResolver) return;
  const commands = raw("app/commands.js");
  if (commands.__tellpc) return;
  commands.__tellpc = true;
  const original = commands.validate;
  commands.validate = (steps) => {
    const swapped = [];
    if (Array.isArray(steps))
      for (const s of steps) {
        if (s?.action === "press" && typeof s.text === "string") {
          try {
            original([{ action: "press", text: s.text }]);
          } catch {
            const chord = tellpcChord(s.text);
            if (chord) {
              swapped.push([s, chord]);
              s.text = "escape"; // a known key, only while Opensky checks the rest
            }
          }
          continue;
        }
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
          v.description +=
            ", or any other installed app by its name (for example PowerPoint, Paint or GitHub Desktop). " +
            "Shortcuts may use any key, including meta alone (the Windows key), f1-f24, insert, printscreen, " +
            "capslock, menu and media keys. To install an app the person doesn't have, open Terminal and run " +
            "winget install with the app's id (the person is asked on their phone first), then open it by name";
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
export const providers = () => load("app/providers.js");
export const connector = () => load("app/connector.js");
// From the app's own dependencies, so the installer bundles it.
export const koffi = () => require("koffi");
export const linuxDriver = () => load("app/linux.js").linux();
