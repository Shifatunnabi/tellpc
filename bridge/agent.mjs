// One Opensky session, driven by requests from the phone.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as opensky from "./opensky.mjs";
import * as win from "./windows.mjs";
import { findApp, openApp } from "./apps.mjs";

// Models used when none is chosen.
const DEFAULT_MODEL = { ollama: "qwen3-vl:2b-instruct" };

// When the phone is asked, in the same words as Opensky's "Ask before" setting.
export const APPROVALS = {
  matters: "Only when it matters",
  all: "Every click and keystroke",
};

const REASONS = {
  pay: "This could pay for or buy something.",
  delete: "This could delete something.",
  run: "This could run a command.",
  send: "This could send something.",
  record: "This could record the screen or sound.",
  move: "This could move something.",
  agree: "This could agree to something.",
  unknown: "TellPC can't tell what this does.",
};

// Where Chrome usually lives. Opensky starts "chrome.exe" by name, which only
// works when its folder is on PATH, and by default it isn't.
function findChrome() {
  if (process.platform === "linux")
    return ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable"].find((file) => fs.existsSync(file));
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA];
  for (const root of roots.filter(Boolean)) {
    const file = path.join(root, "Google", "Chrome", "Application", "chrome.exe");
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function launchDetached(file) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, [], { detached: true, stdio: "ignore" });
    child.once("error", () => reject(Error("Could not open " + path.basename(file) + ".")));
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

// ai: { provider, model, customUrl, customKey, prepare } where prepare()
// points Opensky at the right ChatGPT connector.
export function createAgent({ screen, ai, approvals = () => "matters" }) {
  const { provider = "chatgpt", model, customUrl, customKey, prepare } = ai;
  const windows = process.platform === "win32";
  const focusedApp = () => windows ? win.focusedApp() : null;
  const { cost } = opensky.cost();
  // "Only when it matters": a step is reviewed (asked about on the phone, and
  // checked against exact pictures of its target) only when Opensky's own
  // rules say it could pay, delete, run, send, record, move or agree to
  // something, or can't tell. Typing stays bound to the focused window either way.
  opensky.setReviewRule((step, original) => {
    if (!original(step)) return false;
    if (approvals() === "all") return true;
    return !!cost(step, { item: null, app: focusedApp() });
  });
  if (windows) opensky.setAppResolver((name) => findApp(name)?.name || null);
  const { createSession, selectProvider } = opensky.cli();
  const { describe } = opensky.approve();
  const { createRunner } = opensky.runner();
  const { createOpen } = opensky.open();
  if (provider === "chatgpt") prepare();
  // The custom server's address and key go only to Opensky's client here,
  // never into the environment of any child process.
  const env =
    provider === "custom"
      ? { OPENSKY_CUSTOM_BASE_URL: customUrl, OPENSKY_CUSTOM_API_KEY: customKey || "" }
      : {};
  const chosen = selectProvider({ provider, model: model || DEFAULT_MODEL[provider] || undefined }, env);

  // Set per request, so events and approvals reach the phone that asked.
  let hooks = null;

  // Opensky's CLI asks about every click and keystroke. Like the desktop
  // app's "Only when it matters", the phone is asked only when Opensky's own
  // rules (app/controls/cost.js) say a step could pay, delete, run, send,
  // record, move or agree to something, or when it can't tell. Every other
  // batch goes ahead, still with Opensky's checks that the target and the
  // focused window haven't changed.
  const approve = async (steps, signal) => {
    if (!hooks) throw Error("Cancelled");
    let kinds = [];
    if (approvals() === "all") kinds = ["all"];
    else {
      const app = focusedApp();
      kinds = [...new Set(steps.map((s) => cost(s, { item: null, app })).filter(Boolean))];
    }
    if (kinds.length) {
      const reasons = kinds.map((k) => REASONS[k]).filter(Boolean);
      await hooks.approve(steps, signal, reasons);
    }
    // The batch was answered on the phone (or needed no answer), not in a
    // terminal on this PC. See markAnswered() in screen.mjs. Only typing
    // batches record a window, so only they get the check it answers.
    if (steps.some((s) => s.action === "type" || s.action === "press")) screen.markAnswered();
  };

  // A newly opened app is brought to the front. Windows keeps it behind the
  // active window when a background app launches it, and the model would
  // otherwise have to click the taskbar to reach it.
  const createRemoteRunner = (options) => {
    const launch = createOpen({ driver: options.driver });
    async function open(name) {
      const before = windows && win.appWindows();
      const chrome = name === "chrome" ? findChrome() : null;
      if (chrome) await launchDetached(chrome);
      else
        await launch(name).catch((e) => {
          // Not one of Opensky's own apps: open it from the Start menu.
          if (windows && /Unsupported app/.test(e.message)) return openApp(name);
          throw e;
        });
      if (windows) await win.focusNewWindow(before);
    }
    // Any key or shortcut, not only the ones Opensky's driver knows.
    if (windows) opensky.widenKeys(options.driver);
    return createRunner({ ...options, open });
  };

  const session = createSession({
    driver: screen.driver,
    provider: chosen,
    createScreen: () => screen,
    createRunner: createRemoteRunner,
    emit: (event) => hooks?.event(event),
    approve,
  });

  return {
    provider,
    model: chosen.model,
    describe,
    get busy() {
      return session.busy;
    },
    async run(text, nextHooks) {
      hooks = nextHooks;
      try {
        return await session.run(text);
      } finally {
        hooks = null;
      }
    },
    cancel: () => session.cancel(),
    close: () => session.close(),
  };
}
