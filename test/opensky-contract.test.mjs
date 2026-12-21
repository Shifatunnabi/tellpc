// Checks every part of Opensky that the TellPC bridge relies on. When a new
// Opensky version breaks one of these, the failing test names what changed.
// Needs vendor/opensky (npm run setup); skipped without it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const opensky = path.join(root, "vendor", "opensky");
const lock = JSON.parse(fs.readFileSync(path.join(root, "opensky.lock.json"), "utf8"));
const skip = !fs.existsSync(path.join(opensky, "node_modules")) && "vendor/opensky isn't set up (npm run setup)";
const require = createRequire(import.meta.url);
const load = (file) => require(path.join(opensky, file));

test("the installed Opensky is the locked version", { skip }, () => {
  assert.equal(load("package.json").version, lock.version);
});

test("the ChatGPT connector version matches the lock", { skip }, () => {
  const source = fs.readFileSync(path.join(opensky, "app", "connector.js"), "utf8");
  assert.match(source, new RegExp(`const version = "${lock.connector.replaceAll(".", "\\.")}"`));
  assert.equal(typeof load("app/connector.js").useConnectorFolder, "function");
});

test("the headless session accepts the hooks the bridge passes", { skip }, () => {
  const cli = load("app/headless/cli.js");
  assert.equal(typeof cli.createSession, "function");
  assert.equal(typeof cli.selectProvider, "function");
  const source = fs.readFileSync(path.join(opensky, "app", "headless", "cli.js"), "utf8");
  for (const hook of ["createScreen", "createRunner", "approve", "emit", "provider"])
    assert.match(source, new RegExp(`\\b${hook}\\b`), `createSession no longer mentions ${hook}`);
  // The review rule is read from controls/guard.js when cli.js loads.
  assert.match(source, /const \{ needsReview \} = require\("\.\.\/controls\/guard"\)/);
});

test("the review rule, cost rules, runner, opener and capture helpers exist", { skip }, () => {
  assert.equal(typeof load("app/controls/guard.js").needsReview, "function");
  assert.equal(typeof load("app/controls/cost.js").cost, "function");
  assert.equal(typeof load("app/headless/runner.js").createRunner, "function");
  assert.equal(typeof load("app/headless/open.js").createOpen, "function");
  const capture = load("app/headless/capture.js");
  assert.equal(typeof capture.fit, "function");
  assert.equal(typeof capture.region, "function");
  assert.equal(typeof load("app/headless/approve.js").describe, "function");
});

test("cost rules still separate ordinary steps from ones that matter", { skip }, () => {
  const { cost } = load("app/controls/cost.js");
  const app = { id: "notepad.exe" };
  assert.equal(cost({ action: "click", x: 500, y: 500, effect: "none" }, { item: null, app }), null);
  assert.equal(cost({ action: "type", text: "hello" }, { item: null, app }), null);
  assert.equal(cost({ action: "press", text: "primary+n" }, { item: null, app }), null);
  assert.equal(cost({ action: "click", x: 500, y: 500, effect: "send" }, { item: null, app }), "send");
  assert.equal(cost({ action: "click", x: 500, y: 500, effect: "pay" }, { item: null, app }), "pay");
});

test("the CLI's typing check after approval still looks the way the bridge expects", { skip }, () => {
  // screen.markAnswered() in the bridge answers exactly this check.
  const source = fs.readFileSync(path.join(opensky, "app", "headless", "target.js"), "utf8");
  assert.match(source, /if \(answered === window\)/);
});

test("TellPC can widen the apps the agent may open", { skip }, async () => {
  const opensky = await import("../bridge/opensky.mjs");
  opensky.setAppResolver((name) => (/^power ?point$/i.test(name) ? "PowerPoint" : null));
  opensky.cli();
  const { validate, tool } = load("app/commands.js");
  const steps = [{ action: "open", text: "powerpoint" }];
  const returned = validate(steps);
  assert.equal(steps[0].text, "PowerPoint");
  assert.equal(returned?.[0]?.text, "PowerPoint", "validate must still return the steps");
  // Apps Opensky knows still work, and unknown names are still refused.
  const known = [{ action: "open", text: "notepad" }];
  validate(known);
  assert.equal(known[0].text, "notepad");
  assert.throws(() => validate([{ action: "open", text: "no such app" }]), /Unsupported app/);
  // The AI is told it may ask for other apps.
  assert.match(JSON.stringify(tool), /any other installed app/);
});

test("TellPC lets the agent press any key, including the Windows key alone", { skip }, async () => {
  const opensky = await import("../bridge/opensky.mjs");
  opensky.cli();
  const { validate, tool } = load("app/commands.js");
  for (const [said, sent] of [["meta", "meta"], ["Win", "meta"], ["F5", "f5"], ["ctrl+shift+esc", "ctrl+shift+escape"], ["printscreen", "printscreen"]]) {
    const steps = [{ action: "press", text: said }];
    validate(steps);
    assert.equal(steps[0].text, sent, said);
  }
  // Opensky's own shortcuts are unchanged, nonsense is still refused.
  const known = [{ action: "press", text: "primary+c" }];
  validate(known);
  assert.equal(known[0].text, "primary+c");
  assert.throws(() => validate([{ action: "press", text: "ctrl+banana" }]), /Unsupported shortcut/);
  assert.throws(() => validate([{ action: "press", text: "f5+a" }]), /Unsupported shortcut/);
  assert.match(JSON.stringify(tool), /winget install/);
  // Keys Opensky's driver doesn't know are pressed and released through key().
  const sent = [];
  const driver = { press: () => { throw Error("Unsupported shortcut"); }, key: (vk, down) => sent.push([vk, down]) };
  opensky.widenKeys(driver);
  driver.press("alt+f4");
  assert.deepEqual(sent, [[18, true], [115, true], [115, false], [18, false]]);
});
