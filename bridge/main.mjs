// TellPC on the PC: a window for setup and management, a tray icon, and the
// bridge that connects out to the relay, pairs phones and runs their
// requests through Opensky. Clicks and typing that matter wait for Allow on
// the phone that asked. Nothing runs while remote control is off, and anyone
// at the PC can stop a request from the banner, the window or the tray.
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
import electronUpdater from "electron-updater";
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
import { APPROVALS, createAgent } from "./agent.mjs";
import { AI, createAI } from "./ai.mjs";
import { preloadApps } from "./apps.mjs";
import { createPointer } from "./pointer.mjs";
import { createScreen } from "./screen.mjs";
import { createStore, migrateFrom } from "./store.mjs";
import * as win from "./windows.mjs";
import * as opensky from "./opensky.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const APPROVAL_TIMEOUT = 2 * 60 * 1000;
const PAIRING_TIMEOUT = 10 * 60 * 1000;
const PAIR_ANSWER_TIMEOUT = 2 * 60 * 1000;
const MAX_COMMAND = 2000;
const windows = process.platform === "win32";
const HIDDEN = process.argv.includes("--hidden"); // started at Windows sign-in
const LINKS = {
  github: "https://github.com/Shifatunnabi/tellpc",
  ollama: "https://ollama.com/download",
  opensky: "https://github.com/saadkamal/opensky",
};

if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId("dev.tellpc.bridge");
app.setName("TellPC");

let store, settings, identity, myId, myAgree, relay, tray, screen, ai, lock, pointer;
let phones = [];
const channels = new Map(); // phone ID -> Channel
let agent = null;
let job = null; // { id, phone, text, status }
const approvals = new Map(); // approval ID -> { phone, finish }
let pairing = null; // { secret, expires, qr, link, busy, request, timer }
let relayState = "offline";
let banner = null;
let bannerText = "";
let mainWindow = null;
let chatgpt = { installed: false, signedIn: false };
let download = null; // { progress } while the ChatGPT connector downloads
let update = { status: "idle" }; // idle | available | downloading | ready | error

// ---------- state for the window ----------

const phoneName = (id) => phones.find((p) => p.id === id)?.name || "phone";
const aiLabel = () => AI[settings.provider]?.label || settings.provider;

function snapshot() {
  return {
    version: app.getVersion(),
    opensky: lock?.version,
    pc: os.hostname(),
    relay: relayState,
    relayUrl: settings.publicUrl,
    enabled: settings.enabled,
    approvals: settings.approvals,
    approvalModes: APPROVALS,
    setupDone: settings.setupDone,
    autoUpdate: settings.autoUpdate,
    showPointer: settings.showPointer !== false,
    startAtLogin: loginEnabled(),
    windows,
    canStartAtLogin: windows && app.isPackaged,
    ai: {
      provider: settings.provider,
      model: settings.model,
      customUrl: settings.customUrl,
      label: aiLabel(),
      choices: AI,
      chatgpt,
      download,
    },
    job: job && { text: job.text, phone: phoneName(job.phone), status: job.status || "" },
    phones: phones.map(({ id, name, added, lastSeen }) => ({ id, name, added, lastSeen })),
    pairing: pairing && {
      qr: pairing.qr,
      link: pairing.link,
      expires: pairing.expires,
      request: pairing.request && { name: pairing.request.name, id: pairing.request.id.slice(0, 8) },
    },
    update,
  };
}

let notifyQueued = false;
function notify() {
  refreshTray();
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("tellpc:state", snapshot());
  });
}

// ---------- the window ----------

function openWindow(view) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    if (view) mainWindow.webContents.send("tellpc:view", view);
    return;
  }
  mainWindow = new BrowserWindow({
    width: 1040,
    height: 700,
    minWidth: 860,
    minHeight: 600,
    show: false,
    title: "TellPC",
    backgroundColor: "#07070d",
    icon: path.join(here, "assets", "tray.png"),
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#07070d", symbolColor: "#a1a0b8", height: 40 },
    webPreferences: {
      preload: path.join(here, "ui", "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.removeMenu();
  // Links never open inside the app.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (e) => e.preventDefault());
  mainWindow.loadFile(path.join(here, "ui", "index.html"));
  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    if (view) mainWindow.webContents.send("tellpc:view", view);
  });
  mainWindow.on("closed", () => (mainWindow = null));
}

const str = (v, max = 300) => (typeof v === "string" ? v.slice(0, max) : "");

function handleIpc() {
  const handle = (name, fn) => ipcMain.handle("tellpc:" + name, (_e, ...args) => fn(...args));
  handle("state", () => snapshot());
  handle("links", () => LINKS);
  handle("open", (which) => LINKS[which] && shell.openExternal(LINKS[which]));
  handle("finishSetup", () => {
    settings.setupDone = true;
    store.saveSettings(settings);
    notify();
  });

  // AI
  handle("chooseAI", async (choice = {}) => {
    if (job) throw Error("Wait until the current request finishes.");
    const provider = Object.hasOwn(AI, choice.provider) ? choice.provider : null;
    if (!provider) throw Error("Unknown AI.");
    settings.provider = provider;
    settings.model = str(choice.model, 120);
    if (provider === "custom") {
      const url = new URL(str(choice.customUrl, 300));
      if (!/^https?:$/.test(url.protocol)) throw Error("Use an http or https address.");
      settings.customUrl = url.href.replace(/\/+$/, "");
      if (typeof choice.customKey === "string") await store.saveSecret(choice.customKey.slice(0, 500));
    }
    store.saveSettings(settings);
    store.log({ event: "ai", provider, model: settings.model });
    agent?.close();
    agent = null;
    notify();
  });
  handle("testAI", async () => ai.test(settings, await store.secret()));
  handle("ollamaModels", async () => ai.ollamaModels());
  handle("chatgptModels", async () => ai.chatgptModels());
  handle("customModels", async (url, key) => ai.customModels(str(url), typeof key === "string" ? key : await store.secret()));
  handle("installChatGPT", async () => {
    if (download) return;
    download = { progress: 0 };
    notify();
    try {
      await ai.installChatGPT((progress) => {
        download = { progress };
        notify();
      });
    } finally {
      download = null;
      await refreshChatGPT();
    }
  });
  handle("signInChatGPT", async () => {
    await ai.signInChatGPT();
    await refreshChatGPT();
  });
  handle("refreshChatGPT", () => refreshChatGPT());

  // Pairing and devices
  handle("startPairing", () => startPairing());
  handle("cancelPairing", () => endPairing());
  handle("decidePairing", (allow) => pairing?.request?.decide(allow === true));
  handle("removePhone", (id) => removePhone(str(id, 40)));
  handle("renamePhone", (id, name) => {
    const phone = phones.find((p) => p.id === id);
    const clean = str(name, 40).replace(/[\u0000-\u001f]/g, "").trim();
    if (!phone || !clean) return;
    phone.name = clean;
    store.savePhones(phones);
    notify();
  });

  // Everything else
  handle("stop", () => stopJob("Stopped at the PC."));
  handle("activity", () => store.readLog(200));
  handle("setSetting", (key, value) => {
    if (key === "enabled" && typeof value === "boolean") {
      settings.enabled = value;
      if (!value) stopJob("Remote control was turned off at the PC.");
      store.log({ event: value ? "enabled" : "disabled" });
    } else if (key === "approvals" && Object.hasOwn(APPROVALS, value)) {
      settings.approvals = value;
      store.log({ event: "approvals", mode: value });
    } else if (key === "autoUpdate" && typeof value === "boolean") {
      settings.autoUpdate = value;
      if (value) checkForUpdates();
    } else if (key === "showPointer" && typeof value === "boolean") {
      settings.showPointer = value;
      if (!value) pointer?.stop();
    } else if (key === "startAtLogin" && typeof value === "boolean") {
      setLogin(value);
    } else throw Error("Unknown setting.");
    store.saveSettings(settings);
    notify();
  });
  handle("openLogFolder", () => shell.openPath(store.dir));
  handle("installUpdate", () => update.status === "ready" && electronUpdater.autoUpdater.quitAndInstall());

  ipcMain.on("tellpc:banner-stop", () => stopJob("Stopped at the PC."));
}

async function refreshChatGPT() {
  chatgpt = await ai.chatgptStatus();
  notify();
}

// ---------- start at login and updates ----------

const loginItem = () => ({ path: process.execPath, args: ["--hidden"] });
function loginEnabled() {
  return windows && app.isPackaged && app.getLoginItemSettings(loginItem()).openAtLogin;
}
function setLogin(enabled) {
  if (!windows || !app.isPackaged) throw Error("Start with Windows works in the installed app.");
  app.setLoginItemSettings({ openAtLogin: enabled, ...loginItem() });
}

function checkForUpdates() {
  if (!windows || !app.isPackaged || !settings.autoUpdate) return;
  electronUpdater.autoUpdater.checkForUpdates().catch(() => {});
}
function setupUpdates() {
  if (!windows || !app.isPackaged) return;
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  const set = (status, extra = {}) => {
    update = { status, ...extra };
    notify();
  };
  autoUpdater.on("update-available", (i) => set("downloading", { version: i.version }));
  autoUpdater.on("download-progress", (p) => set("downloading", { version: update.version, progress: p.percent / 100 }));
  autoUpdater.on("update-downloaded", (i) => set("ready", { version: i.version }));
  autoUpdater.on("update-not-available", () => set("idle"));
  autoUpdater.on("error", () => set("idle"));
  checkForUpdates();
  setInterval(checkForUpdates, 6 * 60 * 60 * 1000).unref();
}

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

let seenTimer = null;
function seen(phoneId) {
  const phone = phones.find((p) => p.id === phoneId);
  if (!phone) return;
  phone.lastSeen = new Date().toISOString();
  clearTimeout(seenTimer);
  seenTimer = setTimeout(() => store.savePhones(phones), 5000);
  notify();
}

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
  seen(from);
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
    version: app.getVersion(),
    enabled: settings.enabled,
    busy: !!job,
    ai: aiLabel() + (settings.model ? ` · ${settings.model}` : ""),
  });
}

async function sendScreenshot(phone) {
  try {
    const image = await screen.phoneFrame();
    if (!settings.enabled) return;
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
  if (!settings.enabled) return sendTo(phone, { t: "rejected", id, reason: "Remote control is off on the PC." });
  if (job) return sendTo(phone, { t: "rejected", id, reason: "The PC is busy with another request." });

  job = { id, phone, text, status: "Starting…" };
  store.log({ phone: phoneName(phone), event: "request", text });
  notify();
  showBanner(`Working on a request from ${phoneName(phone)}…`);
  if (pointer && settings.showPointer !== false) {
    pointer.start();
    pointer.phase("thinking");
  }
  await sendTo(phone, { t: "job", id, state: "started", text });

  let result;
  try {
    agent ??= createAgent({
      screen,
      ai: {
        provider: settings.provider,
        model: settings.model,
        customUrl: settings.customUrl,
        customKey: settings.provider === "custom" ? await store.secret() : "",
        prepare: () => ai.prepareChatGPT(),
      },
      approvals: approvalMode,
    });
    result = await agent.run(text, {
      event: (event) => {
        if (pointer && event.type === "action") {
          const steps = event.steps || [];
          const actions = steps.map((s) => s.action);
          pointer.phase(
            actions.some((a) => a.includes("click")) ? "clicking" : actions.some((a) => KEYBOARD.has(a)) ? "typing" : "thinking",
          );
          // Show where it's working: the first target on screen (Opensky's
          // 0–1000 grid), or the window that typing goes to.
          const spot = steps.find((s) => Number.isFinite(s.x) && Number.isFinite(s.y));
          if (spot) {
            const b = win.bounds();
            pointer.goTo({ x: b.x + (spot.x / 1000) * b.width, y: b.y + (spot.y / 1000) * b.height });
          } else if (actions.some((a) => KEYBOARD.has(a) || a === "open")) {
            // Opened apps and typing land in the focused window, once it's there.
            setTimeout(() => pointer.goTo(win.focusedCenter()), actions.includes("open") ? 900 : 0);
          }
        }
        if (event.type === "status") {
          if (/look|think|check/i.test(event.text)) pointer?.phase("thinking");
          showBanner(event.text);
          job.status = event.text;
          notify();
        }
        sendTo(phone, { t: "event", id, event }).catch(() => {});
      },
      approve: (steps, signal, reasons) => askPhone(phone, id, steps, signal, reasons),
    });
  } catch (e) {
    agent = null; // a failed setup shouldn't stick
    result = { ok: false, message: e.message };
    sendTo(phone, { t: "event", id, event: { type: "error", message: e.message } }).catch(() => {});
  }
  store.log({ phone: phoneName(phone), event: "result", ok: result.ok, text: result.text ?? result.message });
  job = null;
  pointer?.stop();
  hideBanner();
  notify();
  await sendTo(phone, { t: "job", id, state: "finished", ok: result.ok });
  // A failed or stopped portal must not prompt for access again on cleanup.
  if (settings.enabled && !result.cancelled && (!screen.driver?.gnome || screen.driver.ready()))
    await sendScreenshot(phone);
}

const approvalMode = () => (Object.hasOwn(APPROVALS, settings.approvals) ? settings.approvals : "matters");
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
  const title = typing && windows && win.windowTitle(win.focused()).slice(0, 120);
  const window = typing ? title || "the focused window" : null;
  return { items, window, lines };
}

// Only an explicit Allow from the phone that asked approves a batch. Silence
// or a lost connection never does.
async function askPhone(phone, jobId, steps, signal, reasons = []) {
  if (signal?.aborted) throw Error("Cancelled");
  const aid = randomToken(9);
  showBanner(`Waiting for Allow on ${phoneName(phone)}…`);
  pointer?.phase("waiting");
  const { items, window, lines } = await describeBatch(steps, signal);
  store.log({ phone: phoneName(phone), event: "approval", steps: lines, window });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error("No answer from the phone in 2 minutes. Nothing was sent.")), APPROVAL_TIMEOUT);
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
        pointer?.phase("thinking");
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
  screen?.close?.();
}

// ---------- pairing ----------

async function startPairing() {
  if (relayState !== "online") throw Error("TellPC isn't connected yet. Check your internet connection.");
  if (pairing) return;
  const secret = randomToken(18);
  const link = pairLink(settings.publicUrl.replace(/\/+$/, "") + "/app", { id: myId, agree: toB64(myAgree), secret });
  const qr = await QRCode.toDataURL(link, {
    margin: 1,
    width: 560,
    errorCorrectionLevel: "M",
    color: { dark: "#07070dff", light: "#ffffffff" },
  });
  pairing = { secret, expires: Date.now() + PAIRING_TIMEOUT, qr, link, busy: false, request: null };
  pairing.timer = setTimeout(endPairing, PAIRING_TIMEOUT);
  // Development only: `npm run bridge -- --pair` prints the link for a desktop browser.
  if (process.argv.includes("--pair")) console.log("Pairing link: " + link);
  notify();
}

function endPairing() {
  if (!pairing) return;
  clearTimeout(pairing.timer);
  pairing.request?.decide(false);
  pairing = null;
  notify();
}

// A phone that proved it has the one-time code waits for Allow in the window.
async function handlePair(from, body) {
  if (!pairing || pairing.busy || Date.now() > pairing.expires) return;
  if (typeof body.k !== "string" || typeof body.x !== "string") return;
  pairing.busy = true;
  const current = pairing;
  try {
    const key = await pairKey(identity, fromB64(body.k), myId, from);
    const m = await unseal(key, from, myId, body.x);
    if (!sameToken(m.secret, current.secret)) return;
    const name = String(m.name || "Phone").replace(/[\u0000-\u001f]/g, "").slice(0, 40) || "Phone";
    const channel = new Channel(key, myId, from);
    const allowed = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), PAIR_ANSWER_TIMEOUT);
      current.request = {
        id: from,
        name,
        decide: (allow) => {
          clearTimeout(timer);
          resolve(allow);
        },
      };
      openWindow("pair");
      notify();
    });
    if (pairing === current) endPairing(); // the code is single use
    if (!allowed) {
      store.log({ phone: name, event: "pair-denied" });
      relay.send(from, { kind: "msg", x: await channel.send({ t: "pair-denied" }) });
      return;
    }
    const now = new Date().toISOString();
    phones = [...phones.filter((p) => p.id !== from), { id: from, name, k: body.k, added: now, lastSeen: now }];
    store.savePhones(phones);
    channels.set(from, channel);
    store.log({ phone: name, event: "paired" });
    notify();
    await sendTo(from, { t: "paired", pc: os.hostname() });
    await sendStatus(from);
  } finally {
    current.busy = false;
  }
}

function removePhone(id) {
  const phone = phones.find((p) => p.id === id);
  if (!phone) return;
  phones = phones.filter((p) => p.id !== id);
  channels.delete(id);
  store.savePhones(phones);
  if (job?.phone === id) stopJob("This phone was removed.");
  store.log({ phone: phone.name, event: "removed" });
  notify();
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
    if (windows) banner.setContentProtection(true);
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
  const status = !settings.enabled
    ? "Remote control is off"
    : job
      ? `Working for ${phoneName(job.phone)}`
      : relayState === "online"
        ? "Ready for your phone"
        : "Connecting…";
  tray.setToolTip("TellPC · " + status);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "TellPC · " + status, enabled: false },
      { type: "separator" },
      { label: "Open TellPC", click: () => openWindow() },
      { label: "Pair a phone…", enabled: relayState === "online", click: () => openWindow("pair") },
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
          notify();
        },
      },
      { type: "separator" },
      { label: "Quit TellPC", click: () => app.quit() },
    ]),
  );
}

// ---------- start ----------

app.on("second-instance", () => openWindow());
app.on("window-all-closed", () => {}); // keep running in the tray

app
  .whenReady()
  .then(async () => {
    lock = opensky.checkVersion();
    // Puts back the system pointer if TellPC ever exited while hiding it.
    if (windows) {
      win.restoreSystemCursors();
      pointer = createPointer();
      preloadApps();
    }
    for (const old of ["OpenDesk", "opendesk-bridge"])
      migrateFrom(path.join(app.getPath("appData"), old), app.getPath("userData"));
    store = createStore(app.getPath("userData"));
    settings = store.settings();
    // Development only: point at a local relay without editing the settings file.
    if (process.env.TELLPC_RELAY_URL || process.env.TELLPC_PUBLIC_URL) {
      const saved = { relayUrl: settings.relayUrl, publicUrl: settings.publicUrl };
      const write = store.saveSettings;
      store.saveSettings = (s) => write({ ...s, ...saved }); // never persist the override
      settings.relayUrl = process.env.TELLPC_RELAY_URL || settings.relayUrl;
      settings.publicUrl = process.env.TELLPC_PUBLIC_URL || settings.publicUrl;
    }
    phones = store.phones();
    identity = await store.identity();
    myId = await identityId(identity);
    myAgree = await rawPublic(identity.agree);
    screen = createScreen();
    if (screen.driver?.gnome) screen.driver.portal.ended = stopJob;
    ai = createAI({ userData: app.getPath("userData"), appData: app.getPath("appData") });
    handleIpc();

    tray = new Tray(nativeImage.createFromPath(path.join(here, "assets", "tray.png")));
    tray.on("click", () => openWindow());
    refreshTray();

    relay = new RelayClient(settings.relayUrl, identity, {
      onMessage: (from, body) => onRelayMessage(from, body),
      onState: (state) => {
        relayState = state;
        notify();
        if (state === "online" && process.argv.includes("--pair") && !pairing) startPairing().catch(() => {});
      },
    });
    await relay.start();
    refreshChatGPT().catch(() => {});
    setupUpdates();
    // The first run, and every start by hand, opens the window. A start at
    // Windows sign-in stays in the tray unless setup isn't finished.
    if (!HIDDEN || !settings.setupDone) openWindow();
    console.log(`TellPC bridge ${myId.slice(0, 8)} using relay ${settings.relayUrl}`);
  })
  .catch((e) => {
    dialog.showErrorBox("TellPC couldn't start", e.message);
    app.exit(1);
  });

app.on("before-quit", () => {
  stopJob("The PC app is closing.");
  pointer?.stop();
  relay?.stop();
  agent?.close();
});

// Never leave the system pointer hidden, whatever way TellPC exits.
process.on("exit", () => {
  try {
    if (windows) win.restoreSystemCursors();
  } catch {}
});
