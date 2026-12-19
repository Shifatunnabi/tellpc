// TellPC bridge: a tray app on the PC. It connects out to the relay, pairs
// with phones, and runs their requests through Opensky. Clicks and typing
// wait for Allow on the phone that asked. Nothing runs while remote control
// is off, and anyone at the PC can stop a request from the banner or the tray.
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  dialog,
  screen as displays,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
} from "electron";
import QRCode from "qrcode";
import {
  Channel,
  fromB64,
  identityId,
  pairKey,
  pairLink,
  randomToken,
  rawPublic,
  sameToken,
  toB64,
  unseal,
} from "../shared/crypto.mjs";
import { RelayClient } from "../shared/relay-client.mjs";
import { APPROVALS, createAgent, PROVIDERS } from "./agent.mjs";

const approvalMode = () => (Object.hasOwn(APPROVALS, settings.approvals) ? settings.approvals : "matters");
import { createScreen } from "./screen.mjs";
import { createStore, migrateFrom } from "./store.mjs";
import * as win from "./windows.mjs";
import * as opensky from "./opensky.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const APPROVAL_TIMEOUT = 2 * 60 * 1000;
const PAIRING_TIMEOUT = 10 * 60 * 1000;
const MAX_COMMAND = 2000;

if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId("dev.tellpc.bridge");
app.setName("TellPC");

let store, settings, identity, myId, myAgree, relay, tray, screen;
let phones = [];
const channels = new Map(); // phone ID -> Channel
let agent = null;
let job = null; // { id, phone, text }
const approvals = new Map(); // approval ID -> { phone, finish }
let pairing = null; // { secret, expires, window, busy }
let relayState = "offline";
let banner = null;
let bannerText = "";
let pairedOnce = false;

// ---------- messaging ----------

async function channelFor(phoneId) {
  if (channels.has(phoneId)) return channels.get(phoneId);
  const phone = phones.find((p) => p.id === phoneId);
  if (!phone) return null;
  const key = await pairKey(identity, fromB64(phone.k), myId, phone.id);
  const channel = new Channel(key, myId, phone.id);
  channels.set(phone.id, channel);
  return channel;
}

async function sendTo(phoneId, message) {
  const channel = await channelFor(phoneId);
  if (!channel) return;
  const x = await channel.send(message);
  relay.send(phoneId, { kind: "msg", x });
}

const phoneName = (id) => phones.find((p) => p.id === id)?.name || "phone";

async function onRelayMessage(from, body) {
  if (!body || typeof body !== "object") return;
  if (body.kind === "pair") return handlePair(from, body).catch(() => {});
  if (body.kind !== "msg" || typeof body.x !== "string") return;
  const channel = await channelFor(from);
  if (!channel) return; // not a paired phone
  let message;
  try {
    message = await channel.receive(body.x);
  } catch {
    return; // forged, replayed or stale
  }
  handlePhone(from, message).catch((e) => console.error("bridge:", e));
}

async function handlePhone(phone, m) {
  if (m.t === "hello") return sendStatus(phone);
  if (m.t === "command") return runCommand(phone, m);
  if (m.t === "answer") {
    const pending = approvals.get(m.aid);
    if (pending && pending.phone === phone)
      pending.finish(m.allow === true ? null : Error("Refused on the phone. Nothing was sent."));
    return;
  }
  if (m.t === "stop") {
    store.log({ phone: phoneName(phone), event: "stop" });
    return stopJob("Stopped from the phone.");
  }
  if (m.t === "screenshot") {
    if (!settings.enabled) return sendTo(phone, { t: "rejected", reason: "Remote control is off on the PC." });
    store.log({ phone: phoneName(phone), event: "screenshot" });
    return sendScreenshot(phone);
  }
}

function sendStatus(phone) {
  return sendTo(phone, {
    t: "status",
    pc: os.hostname(),
    enabled: settings.enabled,
    busy: !!job,
    ai: PROVIDERS[settings.provider]?.label || settings.provider,
  });
}

async function sendScreenshot(phone) {
  try {
    const image = await screen.phoneFrame();
    await sendTo(phone, { t: "screenshot", image, at: Date.now() });
  } catch (e) {
    await sendTo(phone, { t: "error", message: "Couldn't take a screenshot: " + e.message });
  }
}

// ---------- requests ----------

async function runCommand(phone, m) {
  const text = typeof m.text === "string" ? m.text.trim().slice(0, MAX_COMMAND) : "";
  const id = typeof m.id === "string" ? m.id.slice(0, 32) : randomToken(6);
  if (!text) return;
  if (!settings.enabled)
    return sendTo(phone, { t: "rejected", id, reason: "Remote control is off on the PC." });
  if (job) return sendTo(phone, { t: "rejected", id, reason: "The PC is busy with another request." });

  job = { id, phone, text };
  store.log({ phone: phoneName(phone), event: "request", text });
  refreshTray();
  showBanner(`Working on a request from ${phoneName(phone)}…`);
  await sendTo(phone, { t: "job", id, state: "started", text });

  let result;
  try {
    agent ??= createAgent({
      screen,
      provider: settings.provider,
      model: settings.model,
      approvals: approvalMode,
    });
    result = await agent.run(text, {
      event: (event) => {
        if (event.type === "status") showBanner(event.text);
        sendTo(phone, { t: "event", id, event }).catch(() => {});
      },
      approve: (steps, signal, reasons) => askPhone(phone, id, steps, signal, reasons),
    });
  } catch (e) {
    result = { ok: false, message: e.message };
    sendTo(phone, { t: "event", id, event: { type: "error", message: e.message } }).catch(() => {});
  }
  store.log({ phone: phoneName(phone), event: "result", ok: result.ok, text: result.text ?? result.message });
  job = null;
  hideBanner();
  refreshTray();
  await sendTo(phone, { t: "job", id, state: "finished", ok: result.ok });
  await sendScreenshot(phone);
}

const POINTER = /click|scroll|move/;
const KEYBOARD = new Set(["type", "press"]);

// What the phone shows for a batch: each step in words, a picture around each
// click or scroll target, and which window typing would go to.
async function describeBatch(steps, signal) {
  const lines = steps.map((s) => agent.describe(s));
  const targets = steps
    .map((s, i) => ({ i, s }))
    .filter(({ s }) => POINTER.test(s.action) && Number.isFinite(s.x) && Number.isFinite(s.y))
    .slice(0, 6);
  let pictures = [];
  try {
    pictures = await screen.snippets(targets.map(({ s }) => ({ x: s.x, y: s.y })), signal);
  } catch {}
  const items = lines.map((text) => ({ text }));
  targets.forEach(({ i }, n) => pictures[n] && (items[i].picture = pictures[n]));
  const typing = steps.some((s) => KEYBOARD.has(s.action));
  const window = typing ? win.windowTitle(win.focused()).slice(0, 120) || "an untitled window" : null;
  return { items, window, lines };
}

// Only an explicit Allow from the phone that asked approves a batch. Silence
// or a lost connection never does.
async function askPhone(phone, jobId, steps, signal, reasons = []) {
  if (signal?.aborted) throw Error("Cancelled");
  const aid = randomToken(9);
  showBanner(`Waiting for Allow on ${phoneName(phone)}…`);
  const { items, window, lines } = await describeBatch(steps, signal);
  store.log({ phone: phoneName(phone), event: "approval", steps: lines, window });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => finish(Error("No answer from the phone in 2 minutes. Nothing was sent.")),
      APPROVAL_TIMEOUT,
    );
    const onAbort = () => finish(Error("Cancelled"));
    signal?.addEventListener("abort", onAbort, { once: true });
    function finish(error) {
      if (!approvals.has(aid)) return;
      approvals.delete(aid);
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      store.log({ phone: phoneName(phone), event: error ? "refused" : "allowed" });
      sendTo(phone, { t: "approval-closed", aid }).catch(() => {});
      if (error) reject(error);
      else {
        showBanner("Allowed on the phone. Working…");
        resolve();
      }
    }
    approvals.set(aid, { phone, finish });
    sendTo(phone, { t: "approval", id: jobId, aid, steps: lines, items, window, reasons }).catch(() =>
      finish(Error("Couldn't reach the phone.")),
    );
  });
}

function stopJob(reason) {
  for (const pending of [...approvals.values()]) pending.finish(Error(reason));
  if (job) agent?.cancel();
}

// ---------- pairing ----------

async function startPairing() {
  if (pairing) return pairing.window?.focus();
  const secret = randomToken(18);
  const link = pairLink(settings.publicUrl.replace(/\/+$/, "") + "/app", { id: myId, agree: toB64(myAgree), secret });
  const qr = await QRCode.toDataURL(link, { margin: 1, width: 320, errorCorrectionLevel: "M" });
  const window = new BrowserWindow({
    width: 440,
    height: 600,
    title: "Pair a phone",
    resizable: false,
    autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  pairing = { secret, expires: Date.now() + PAIRING_TIMEOUT, window, busy: false };
  // Development only: `npm run bridge -- --pair` prints the link for a desktop browser.
  if (process.argv.includes("--pair")) console.log("Pairing link: " + link);
  const timer = setTimeout(() => window.close(), PAIRING_TIMEOUT);
  window.on("closed", () => {
    clearTimeout(timer);
    pairing = null;
  });
  window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(pairPage(qr, link)));
}

function pairPage(qr, link) {
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
body{font:15px system-ui,sans-serif;background:#0f1420;color:#e8ecf4;margin:0;padding:24px;text-align:center}
h1{font-size:20px;margin:0 0 8px}p{color:#aab3c5;line-height:1.45;margin:8px 0}
img{background:#fff;border-radius:12px;padding:10px;margin:14px auto;display:block}
code{display:block;user-select:all;word-break:break-all;font-size:11px;color:#7f8aa3;background:#161d2d;border-radius:8px;padding:8px;margin-top:10px;text-align:left}
</style></head><body>
<h1>Pair a phone</h1>
<p>Scan this with your phone's camera and open the link.</p>
<img src="${qr}" width="300" height="300" alt="Pairing QR code">
<p>The code works once, for 10 minutes. This PC will ask you to confirm the phone.</p>
<p>Testing on this PC? Open the link in a browser:</p>
<code>${esc(link)}</code>
</body></html>`;
}

async function handlePair(from, body) {
  if (!pairing || pairing.busy || Date.now() > pairing.expires) return;
  if (typeof body.k !== "string" || typeof body.x !== "string") return;
  pairing.busy = true;
  try {
    const key = await pairKey(identity, fromB64(body.k), myId, from);
    const m = await unseal(key, from, myId, body.x);
    if (!sameToken(m.secret, pairing.secret)) return;
    const name = String(m.name || "Phone").replace(/[\u0000-\u001f]/g, "").slice(0, 40) || "Phone";
    pairing.window?.close(); // the code is single use
    const channel = new Channel(key, myId, from);
    const { response } = await dialog.showMessageBox({
      type: "question",
      buttons: ["Deny", "Allow"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: "TellPC: pair a phone",
      message: `Allow "${name}" to control this PC?`,
      detail:
        `Device ${from.slice(0, 8)}. It will be able to send requests, see the screen and approve ` +
        "clicks and typing. You can remove it from the tray menu at any time.",
    });
    if (response !== 1) {
      store.log({ phone: name, event: "pair-denied" });
      relay.send(from, { kind: "msg", x: await channel.send({ t: "pair-denied" }) });
      return;
    }
    phones = [...phones.filter((p) => p.id !== from), { id: from, name, k: body.k, added: new Date().toISOString() }];
    store.savePhones(phones);
    channels.set(from, channel);
    store.log({ phone: name, event: "paired" });
    refreshTray();
    await sendTo(from, { t: "paired", pc: os.hostname() });
  } finally {
    if (pairing) pairing.busy = false;
  }
}

function removePhone(id) {
  const phone = phones.find((p) => p.id === id);
  phones = phones.filter((p) => p.id !== id);
  channels.delete(id);
  store.savePhones(phones);
  if (job?.phone === id) stopJob("This phone was removed.");
  store.log({ phone: phone?.name, event: "removed" });
  refreshTray();
}

// ---------- banner ----------

function showBanner(text) {
  if (!banner || banner.isDestroyed()) {
    const { workArea } = displays.getPrimaryDisplay();
    banner = new BrowserWindow({
      width: 520,
      height: 64,
      x: Math.round(workArea.x + (workArea.width - 520) / 2),
      y: workArea.y + workArea.height - 64 - 16,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      show: false,
      webPreferences: {
        preload: path.join(here, "banner-preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    banner.setAlwaysOnTop(true, "screen-saver");
    // Keep the banner out of screenshots, so the model and the phone see the desktop.
    banner.setContentProtection(true);
    banner.loadFile(path.join(here, "ui", "banner.html"));
    banner.webContents.once("did-finish-load", () => banner?.webContents.send("tellpc:text", bannerText));
  }
  bannerText = text;
  if (!banner.webContents.isLoading()) banner.webContents.send("tellpc:text", text);
  if (!banner.isVisible()) banner.showInactive();
}

function hideBanner() {
  banner?.hide();
}

// ---------- tray ----------

function refreshTray() {
  if (!tray) return;
  const online = relayState === "online";
  const status = !settings.enabled
    ? "Remote control is off"
    : job
      ? `Working for ${phoneName(job.phone)}`
      : online
        ? "Ready for your phone"
        : "Connecting to the relay…";
  tray.setToolTip("TellPC · " + status);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "TellPC · " + status, enabled: false },
      { type: "separator" },
      { label: "Stop current request", enabled: !!job, click: () => stopJob("Stopped at the PC.") },
      {
        label: "Allow remote control",
        type: "checkbox",
        checked: settings.enabled,
        click: (item) => {
          settings.enabled = item.checked;
          store.saveSettings(settings);
          if (!settings.enabled) stopJob("Remote control was turned off at the PC.");
          store.log({ event: settings.enabled ? "enabled" : "disabled" });
          refreshTray();
        },
      },
      {
        label: "Ask the phone before",
        submenu: Object.entries(APPROVALS).map(([mode, label]) => ({
          label,
          type: "radio",
          checked: approvalMode() === mode,
          click: () => {
            settings.approvals = mode;
            store.saveSettings(settings);
            store.log({ event: "approvals", mode });
            refreshTray();
          },
        })),
      },
      { type: "separator" },
      { label: "Pair a phone…", enabled: online, click: () => startPairing() },
      {
        label: "Paired phones",
        submenu: phones.length
          ? phones.map((p) => ({
              label: p.name,
              submenu: [{ label: `Remove ${p.name}`, click: () => removePhone(p.id) }],
            }))
          : [{ label: "None yet", enabled: false }],
      },
      {
        label: "AI",
        submenu: Object.entries(PROVIDERS).map(([id, p]) => ({
          label: p.label,
          type: "radio",
          checked: settings.provider === id,
          enabled: !job,
          click: () => {
            settings.provider = id;
            settings.model = "";
            store.saveSettings(settings);
            agent?.close();
            agent = null;
            refreshTray();
          },
        })),
      },
      { type: "separator" },
      { label: "Open activity log", click: () => shell.openPath(store.paths.log) },
      { label: "Open settings file", click: () => shell.openPath(store.paths.settings) },
      { type: "separator" },
      { label: "Quit TellPC", click: () => app.quit() },
    ]),
  );
}

// ---------- start ----------

app.on("second-instance", () => tray?.popUpContextMenu());
app.on("window-all-closed", () => {}); // keep running in the tray

app.whenReady().then(async () => {
  opensky.checkVersion();
  for (const old of ["OpenDesk", "opendesk-bridge"]) migrateFrom(path.join(app.getPath("appData"), old), app.getPath("userData"));
  store = createStore(app.getPath("userData"));
  settings = store.settings();
  phones = store.phones();
  identity = await store.identity();
  myId = await identityId(identity);
  myAgree = await rawPublic(identity.agree);
  screen = createScreen();

  ipcMain.on("tellpc:stop", () => stopJob("Stopped at the PC."));

  tray = new Tray(nativeImage.createFromPath(path.join(here, "assets", "tray.png")));
  tray.on("click", () => tray.popUpContextMenu());
  refreshTray();

  relay = new RelayClient(settings.relayUrl, identity, {
    onMessage: (from, body) => onRelayMessage(from, body),
    onState: (state) => {
      relayState = state;
      refreshTray();
      if (state === "online" && process.argv.includes("--pair") && !pairedOnce) {
        pairedOnce = true;
        startPairing();
      }
    },
  });
  await relay.start();
  console.log(`TellPC bridge ${myId.slice(0, 8)} using relay ${settings.relayUrl}`);
}).catch((e) => {
  dialog.showErrorBox("TellPC couldn't start", e.message);
  app.exit(1);
});

app.on("before-quit", () => {
  stopJob("The PC app is closing.");
  relay?.stop();
  agent?.close();
});
