// The phone side of TellPC. It holds this phone's keys, keeps a list of
// paired PCs, talks to each through the relay with end-to-end encryption,
// and shows what they do. No AI runs here.
import {
  Channel,
  createIdentity,
  fromB64,
  identityId,
  pairKey,
  rawPublic,
  readPairLink,
  seal,
  toB64,
} from "/shared/crypto.mjs";
import { RelayClient } from "/shared/relay-client.mjs";

const root = document.getElementById("root");

// ---------- storage: keys stay non-extractable in IndexedDB ----------

function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("tellpc", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("kv");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function kv(mode, fn) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", mode);
    const request = fn(tx.objectStore("kv"));
    tx.oncomplete = () => resolve(request?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const load = (key) => kv("readonly", (s) => s.get(key));
const save = (key, value) => kv("readwrite", (s) => s.put(value, key));
const remove = (key) => kv("readwrite", (s) => s.delete(key));

// ---------- state ----------

let identity, myId, relay;
let pcs = []; // [{ id, k, name, ai, version, lastSeen }]
let phoneName = "";
const live = new Map(); // pc id -> { online, busy, enabled, feed: [], approval, shot, shotAt, history: [] }
const channels = new Map(); // pc id -> Channel
let view = "loading"; // loading | message | home | pair | session | settings
let current = null; // pc id in the session view
let message = "";
let pending = null; // pairing in progress: { link, key, channel, sent, timer, status }
let relayState = "connecting";
let menu = false;

const relayUrl = () => (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/relay";
const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pcById = (id) => pcs.find((p) => p.id === id);

function liveOf(id) {
  if (!live.has(id)) live.set(id, { online: null, busy: false, enabled: true, feed: [], approval: null, shot: null, history: [] });
  return live.get(id);
}

function ago(iso) {
  if (!iso) return "not seen yet";
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return "active just now";
  if (s < 3600) return `active ${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `active ${Math.floor(s / 3600)} h ago`;
  return "active " + new Date(iso).toLocaleDateString();
}

function toast(text, kind = "info") {
  const el = document.createElement("div");
  el.className =
    "fade-in always pointer-events-auto w-full max-w-md rounded-2xl px-4 py-3 text-sm shadow-2xl ring-1 " +
    (kind === "error" ? "bg-[#2a1215] text-[#ffb4b6] ring-rose/40" : "bg-ink-3 text-white ring-white/10");
  el.textContent = text;
  document.getElementById("toasts").append(el);
  setTimeout(() => el.remove(), 4500);
}

// ---------- start ----------

async function boot() {
  if (!window.isSecureContext || !globalThis.crypto?.subtle) {
    message = "Open TellPC over HTTPS. Browsers only allow its encryption on secure pages.";
    return show("message");
  }
  navigator.serviceWorker?.register("/app/sw.js", { scope: "/app/" }).catch(() => {});

  identity = await load("identity");
  if (!identity) {
    identity = await createIdentity(false);
    await save("identity", identity);
  }
  myId = await identityId(identity);
  phoneName = (await load("phoneName")) || "";
  pcs = (await load("pcs")) || [];
  // Earlier versions kept a single PC.
  const old = await load("pc");
  if (old && !pcs.some((p) => p.id === old.id)) {
    pcs.push(old);
    await save("pcs", pcs);
  }
  if (old) await remove("pc");
  for (const p of pcs) liveOf(p.id).history = (await load("history:" + p.id)) || [];

  relay = new RelayClient(relayUrl(), identity, {
    onMessage: (from, body) => onMessage(from, body).catch(() => {}),
    onState: onRelayState,
    onOffline: (id) => {
      if (pcById(id)) liveOf(id).online = false;
      render();
    },
    onPresence: (online) => {
      for (const [id, on] of Object.entries(online)) if (pcById(id)) liveOf(id).online = on;
      render();
    },
  });
  await relay.start();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      relay.wake();
      if (relay.ready && current) send(current, { t: "hello" }, true);
      refreshPresence();
    }
  });
  window.addEventListener("hashchange", () => location.hash.startsWith("#p=") && location.reload());
  setInterval(refreshPresence, 15000);

  if (location.hash.startsWith("#p=")) {
    try {
      startPair(readPairLink(location.hash.slice(3)));
      return;
    } catch (e) {
      history.replaceState(null, "", location.pathname);
      toast(e.message, "error");
    }
  }
  // A fresh start (the app was closed or swiped away) always begins on
  // "Which PC?", so you choose which computer you're talking to.
  show("home", null);
}

function refreshPresence() {
  if (relay?.ready && pcs.length) relay.presence(pcs.map((p) => p.id));
}

function onRelayState(state) {
  relayState = state;
  if (state === "online") {
    if (pending && !pending.sent) sendPair();
    refreshPresence();
    for (const p of pcs) send(p.id, { t: "hello" }, true);
  }
  render();
}

async function channelFor(id) {
  if (channels.has(id)) return channels.get(id);
  const p = pcById(id);
  if (!p) return null;
  const c = new Channel(await pairKey(identity, fromB64(p.k), myId, p.id), myId, p.id);
  channels.set(id, c);
  return c;
}

async function send(id, msg, quiet = false) {
  const c = await channelFor(id);
  if (!c) return false;
  const x = await c.send(msg);
  if (!relay.send(id, { kind: "msg", x })) {
    if (!quiet) toast("Not connected. Trying again…", "error");
    return false;
  }
  return true;
}

async function onMessage(from, body) {
  if (!body || body.kind !== "msg" || typeof body.x !== "string") return;
  if (pending && from === pending.link.id) return onPairReply(body.x);
  const c = await channelFor(from);
  if (!c) return;
  handle(from, await c.receive(body.x));
}

// ---------- pairing ----------

function startPair(link) {
  pending = { link, status: "" };
  show("pair");
}

async function pair(name) {
  phoneName = name;
  await save("phoneName", name);
  const { link } = pending;
  const key = await pairKey(identity, fromB64(link.k), myId, link.id);
  Object.assign(pending, { key, channel: new Channel(key, myId, link.id), status: "Contacting your PC…", sent: false });
  render();
  sendPair();
  // The relay doesn't hold messages: if this phone was disconnected when Allow
  // was clicked (screen off, Chrome in the background), the PC's "paired"
  // reply is lost. So while waiting, ask the PC every few seconds. Once it has
  // added this phone it answers with its status, which completes pairing too.
  const waiting = pending;
  pending.poll = setInterval(async () => {
    if (pending !== waiting || waiting.failed) return clearInterval(waiting.poll);
    if (!waiting.sent || !relay.ready) return sendPair();
    relay.send(waiting.link.id, { kind: "msg", x: await waiting.channel.send({ t: "hello" }) });
  }, 4000);
  pending.timer = setTimeout(() => {
    if (!pending) return;
    clearInterval(pending.poll);
    pending.status = "No answer. Make sure the pairing code is still showing on your PC, then try again.";
    pending.failed = true;
    render();
  }, 150000);
}

async function sendPair() {
  if (!pending?.key || pending.sent || !relay.ready) return;
  const { link, key } = pending;
  const x = await seal(key, myId, link.id, { secret: link.s, name: phoneName });
  if (relay.send(link.id, { kind: "pair", k: toB64(await rawPublic(identity.agree)), x })) {
    pending.sent = true;
    pending.status = "Now tap Allow on your PC.";
    render();
  }
}

async function onPairReply(x) {
  const waiting = pending;
  const m = await waiting.channel.receive(x);
  if (pending !== waiting) return;
  if (m.t !== "pair-denied" && m.t !== "paired" && m.t !== "status") return;
  // "paired" and a status reply can arrive together: finish only once.
  if (!pending || pending.done) return;
  pending.done = true;
  clearTimeout(pending.timer);
  clearInterval(pending.poll);
  if (m.t === "pair-denied") {
    pending.status = "Your PC said no. You can scan the code again.";
    pending.failed = true;
    return render();
  }
  // "paired", or the status the PC sends a phone it knows (see the poll in pair()).
  const { link, channel } = pending;
  const pc = { id: link.id, k: link.k, name: String(m.pc || "Your PC").slice(0, 60), lastSeen: new Date().toISOString() };
  pcs = [...pcs.filter((p) => p.id !== pc.id), pc];
  await save("pcs", pcs);
  channels.set(pc.id, channel);
  liveOf(pc.id).online = true;
  pending = null;
  history.replaceState(null, "", location.pathname);
  toast(`Paired with ${pc.name}.`);
  show("session", pc.id);
  setTimeout(offerInstall, 1200); // once they've seen it work
}

// ---------- messages from a PC ----------

function line(id, kind, text) {
  const feed = liveOf(id).feed;
  feed.push({ kind, text: String(text ?? "") });
  if (feed.length > 200) feed.splice(0, feed.length - 200);
}

function handle(id, m) {
  const l = liveOf(id);
  const p = pcById(id);
  l.online = true;
  if (p) p.lastSeen = new Date().toISOString();
  switch (m.t) {
    case "status":
      if (!m.busy) l.approval = null;
      Object.assign(l, { busy: !!m.busy, enabled: m.enabled !== false });
      if (p) {
        p.name = String(m.pc || p.name).slice(0, 60);
        p.ai = String(m.ai || "").slice(0, 80);
        p.version = String(m.version || "").slice(0, 20);
        save("pcs", pcs);
      }
      break;
    case "job":
      l.busy = m.state === "started";
      if (m.state === "finished") l.approval = null;
      break;
    case "event":
      onEvent(id, m.event || {});
      break;
    case "approval":
      if (l.approval?.aid === m.aid) break;
      l.approval = m;
      navigator.vibrate?.(200);
      if (current !== id) toast(`${p?.name || "A PC"} is asking you to allow something.`);
      break;
    case "approval-closed":
      if (l.approval?.aid === m.aid) l.approval = null;
      break;
    case "screenshot":
      if (typeof m.image === "string" && m.image.startsWith("data:image/jpeg;base64,")) Object.assign(l, { shot: m.image, shotAt: m.at || Date.now() });
      break;
    case "rejected":
      line(id, "error", m.reason || "The PC refused the request.");
      break;
    case "error":
      line(id, "error", m.message || "Something went wrong on the PC.");
      break;
  }
  render();
}

function onEvent(id, event) {
  const feed = liveOf(id).feed;
  const last = feed.at(-1);
  if (event.type === "status") {
    const text = String(event.text || "");
    // Streamed replies grow; replace the line instead of adding one per word.
    if (last?.kind === "status" && text.startsWith(last.text)) last.text = text;
    else line(id, "status", text);
  } else if (event.type === "action")
    line(id, "action", "→ " + (event.steps || []).map((s) => s.action + (s.text ? ` “${s.text}”` : "")).join(", "));
  else if (event.type === "done") {
    if (last?.kind === "status" && last.text.trim() === String(event.text || "").trim()) feed.pop();
    line(id, "answer", event.text || "Done");
  } else if (event.type === "error") line(id, "error", event.message || "That didn't work.");
}

// ---------- icons (stroke icons, 24×24) ----------

const ICONS = {
  monitor: "M3 4h18v12H3zM8 20h8M12 16v4",
  link: "M10 13a5 5 0 007 0l3-3a5 5 0 00-7-7l-1 1M14 11a5 5 0 00-7 0l-3 3a5 5 0 007 7l1-1",
  plus: "M12 5v14M5 12h14",
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 17a4 4 0 100-8 4 4 0 000 8z",
  settings:
    "M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 00-2-1.2L14 3h-4l-.5 2.6a7 7 0 00-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 000 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 002 1.2L10 21h4l.5-2.6a7 7 0 002-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z",
  back: "M19 12H5M12 19l-7-7 7-7",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  send: "M22 2L11 13M22 2l-7 20-4-9-9-4z",
  mic: "M12 2a3 3 0 00-3 3v7a3 3 0 006 0V5a3 3 0 00-3-3zM19 10v2a7 7 0 01-14 0v-2M12 19v3",
  refresh: "M21 12a9 9 0 11-3-6.7L21 8M21 3v5h-5",
  trash: "M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15",
  eraser: "M20 20H9L4 15l10-10 7 7-8 8M14 5l5 5",
  scan: "M4 8V5a1 1 0 011-1h3M16 4h3a1 1 0 011 1v3M20 16v3a1 1 0 01-1 1h-3M8 20H5a1 1 0 01-1-1v-3M7 12h10",
  close: "M6 6l12 12M18 6L6 18",
  download: "M12 3v12M7 10l5 5 5-5M5 21h14",
  share: "M12 3v12M8 7l4-4 4 4M5 12v8h14v-8",
};
const icon = (name, cls = "h-5 w-5") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${name === "more" ? 3 : 1.8}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

// ---------- getting the app on the home screen ----------
// Android (Chrome): after pairing, offer the real Install button; the
// installed app shares this page's storage, so the pairing comes along.
// iPhone (Safari): a home-screen app gets its own separate storage, so
// pairing in Safari wouldn't carry over. There the pair screen suggests adding
// it to the home screen first and pairing from the app.

const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let installPrompt = null; // Chrome's deferred install prompt
let installSheet = false;
let installDismissed = false;
load("installDismissed").then((v) => (installDismissed = !!v)).catch(() => {});
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault(); // shown from our own sheet instead
  installPrompt = e;
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  installSheet = false;
  render();
});

function offerInstall() {
  if (standalone || iphone || installDismissed) return;
  installSheet = true;
  render();
}

function dismissInstall() {
  installSheet = false;
  installDismissed = true;
  save("installDismissed", true).catch(() => {});
  render();
}

function installSheetView() {
  const how = installPrompt
    ? `<button class="btn-primary w-full py-3 text-base inline-flex items-center justify-center gap-2" data-action="install-app">${icon("download")}Install app</button>`
    : `<p class="rounded-xl bg-white/5 px-3.5 py-3 text-sm text-mist ring-1 ring-white/10">In Chrome, tap <b class="text-white">⋮</b> (top right), then <b class="text-white">Add to home screen</b> or <b class="text-white">Install app</b>.</p>`;
  return `<div class="fixed inset-0 z-50 flex items-end bg-black/60 backdrop-blur-sm" data-key="install-sheet">
    <div class="w-full rounded-t-3xl bg-ink-2 px-5 pb-[max(20px,env(safe-area-inset-bottom))] pt-5 ring-1 ring-white/10 fade-in always" role="dialog" aria-label="Get the TellPC app">
      <div class="mx-auto mb-4 h-1 w-10 rounded-full bg-white/15"></div>
      <div class="flex items-start gap-3">
        <img src="/app/icon-192.png" width="48" height="48" alt="" class="rounded-2xl" />
        <div><div class="text-lg font-semibold">Get the TellPC app</div>
          <p class="mt-0.5 text-sm text-mist">Open it from your home screen in one tap. Your pairing comes with it.</p></div>
      </div>
      <div class="mt-5">${how}</div>
      <button class="mt-2 w-full py-3 text-sm text-mist" data-action="install-later">Continue in browser</button>
    </div></div>`;
}

// iPhone, in Safari, on the pair screen: add to the home screen first.
function iphoneTip() {
  if (!iphone || standalone || installDismissed) return "";
  return `<div class="mt-6 rounded-2xl bg-violet/10 p-4 text-sm ring-1 ring-violet/30" data-key="iphone-tip">
    <div class="flex items-center gap-2 font-semibold text-white">${icon("download", "h-4 w-4 text-violet")}Want TellPC on your home screen?</div>
    <p class="mt-1.5 text-mist">Add it first: tap <span class="inline-flex translate-y-0.5 text-white">${icon("share", "h-4 w-4")}</span> <b class="text-white">Share</b>, then <b class="text-white">Add to Home Screen</b>. Open it from there and scan the code again. On iPhone, pairing here in Safari doesn't carry over to the home screen app.</p>
    <button class="mt-2 text-violet" data-action="install-later">Continue in Safari</button>
  </div>`;
}

// ---------- rendering ----------

function show(next, pcId) {
  view = next;
  if (pcId !== undefined) current = pcId;
  menu = false;
  stickToBottom = true;
  render();
  if (next === "session" && current) send(current, { t: "hello" }, true);
}

function statusPill(l) {
  if (l.online === false) return `<span class="pill-off"><span class="dot bg-mist"></span>Offline</span>`;
  if (l.online === null) return `<span class="pill-off"><span class="dot bg-mist pulse"></span>Checking</span>`;
  if (!l.enabled) return `<span class="pill-off"><span class="dot bg-mist"></span>Off</span>`;
  if (l.busy) return `<span class="pill-busy"><span class="dot bg-amber pulse"></span>Working</span>`;
  return `<span class="pill-online"><span class="dot bg-mint"></span>Online</span>`;
}

const logo = `<img src="/app/icon-192.png" width="32" height="32" alt="" class="rounded-xl" />`;
const iconButton = (name, action, label, extra = "") =>
  `<button class="grid h-10 w-10 place-items-center rounded-xl text-mist ring-1 ring-white/10 transition hover:bg-white/5 hover:text-white active:scale-95" data-action="${action}" aria-label="${label}" ${extra}>${icon(name)}</button>`;

function topbar(left, right = "", after = "") {
  return `<header class="relative z-30 flex shrink-0 items-center gap-3 border-b border-line bg-ink/85 px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))] backdrop-blur-xl">${left}<div class="ml-auto flex items-center gap-2">${right}</div>${after}</header>`;
}

// The on-screen keyboard: keep the chat exactly inside the visible area, so
// the text box sits right above the keyboard instead of under it.
function fitViewport() {
  const vv = window.visualViewport;
  const h = vv ? vv.height : window.innerHeight;
  document.documentElement.style.setProperty("--app-h", h + "px");
  document.documentElement.style.setProperty("--app-top", (vv ? vv.offsetTop : 0) + "px");
  const feed = document.getElementById("feed");
  if (feed && stickToBottom) feed.scrollTop = feed.scrollHeight;
}
window.visualViewport?.addEventListener("resize", fitViewport);
window.visualViewport?.addEventListener("scroll", fitViewport);
window.addEventListener("resize", fitViewport);
fitViewport();

// The splash (index.html) stays at least this long, then fades to the app.
const SPLASH_MIN = matchMedia("(prefers-reduced-motion: reduce)").matches ? 250 : 1300;
const splashStart = performance.now();
function hideSplash() {
  const splash = document.getElementById("splash");
  if (!splash || splash.dataset.leaving) return;
  splash.dataset.leaving = "1";
  setTimeout(() => {
    splash.classList.add("done");
    setTimeout(() => splash.remove(), 700);
  }, Math.max(0, SPLASH_MIN - (performance.now() - splashStart)));
}
setTimeout(hideSplash, 6000); // never stuck behind it, even offline

let lastHtml = "";
let lastScreen = "";
let stickToBottom = true;

function render() {
  if (view !== "loading") hideSplash();
  const html = draw() + (installSheet && view === "session" ? installSheetView() : "");
  if (html === lastHtml) return; // nothing changed: no redraw, no flicker
  lastHtml = html;
  const feed = document.getElementById("feed");
  if (feed) {
    const newApproval = current && liveOf(current).approval && !feed.querySelector('[role="alertdialog"]');
    stickToBottom = !!newApproval || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 40;
  }
  const screen = `${view}:${current}`;
  if (screen !== lastScreen) {
    lastScreen = screen;
    root.classList.add("enter");
    setTimeout(() => root.classList.remove("enter"), 400);
  }
  // Patch the page instead of replacing it: the text box keeps its focus and
  // the keyboard stays open, images don't reload, and nothing jumps.
  const next = document.createElement("template");
  next.innerHTML = html;
  morphChildren(root, next.content);
  for (const ring of root.querySelectorAll("[data-fx]")) {
    ring.style.left = Number(ring.dataset.fx) * 100 + "%";
    ring.style.top = Number(ring.dataset.fy) * 100 + "%";
  }
  const newFeed = document.getElementById("feed");
  if (newFeed && stickToBottom) newFeed.scrollTop = newFeed.scrollHeight;
}

// A small DOM patcher. Elements with an id or data-key are matched by it,
// the rest by position and tag. Typed text, focus, scroll positions and
// loaded images all survive a redraw.
const keyOf = (el) => (el.nodeType === 1 ? el.id || el.dataset?.key || "" : "");
function morphChildren(from, to) {
  const keyed = new Map();
  for (const child of from.children) if (keyOf(child)) keyed.set(keyOf(child), child);
  let cur = from.firstChild;
  for (const node of [...to.childNodes]) {
    const key = keyOf(node);
    let match = null;
    if (key) match = keyed.get(key)?.nodeName === node.nodeName ? keyed.get(key) : null;
    else if (cur && cur.nodeType === node.nodeType && cur.nodeName === node.nodeName && !keyOf(cur)) match = cur;
    if (!match) {
      from.insertBefore(node, cur);
      continue;
    }
    if (match === cur) cur = cur.nextSibling;
    else from.insertBefore(match, cur);
    morphNode(match, node);
  }
  while (cur) {
    const next = cur.nextSibling;
    cur.remove();
    cur = next;
  }
}
function morphNode(el, next) {
  if (el.nodeType !== 1) {
    if (el.nodeValue !== next.nodeValue) el.nodeValue = next.nodeValue;
    return;
  }
  for (const { name, value } of [...next.attributes]) if (el.getAttribute(name) !== value) el.setAttribute(name, value);
  // Drawn from code: their size and content belong to the code that draws them.
  if (el.tagName === "CANVAS" || el.tagName === "VIDEO") return;
  // style is only ever set from code (positions, sizes), never in the markup.
  for (const { name } of [...el.attributes]) if (name !== "style" && !next.hasAttribute(name)) el.removeAttribute(name);
  morphChildren(el, next);
}

function draw() {
  if (view === "loading") return `<div class="m-auto text-mist">Starting…</div>`;
  if (view === "message") return `<div class="m-auto max-w-sm p-6 text-center">${logo}<p class="mt-4 text-mist">${esc(message)}</p></div>`;
  if (view === "pair") return pairView();
  if (view === "settings") return settingsView();
  if (view === "session" && pcById(current)) return sessionView();
  return homeView();
}

function homeView() {
  const cards = pcs.length
    ? pcs
        .map((p) => {
          const l = liveOf(p.id);
          return `<button class="card flex w-full items-center gap-4 p-4 text-left transition active:scale-[0.99]" data-action="open" data-id="${esc(p.id)}">
            <div class="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-violet/15 text-violet ring-1 ring-violet/30">${icon("monitor", "h-6 w-6")}</div>
            <div class="min-w-0 flex-1"><div class="truncate font-semibold">${esc(p.name)}</div>
              <div class="truncate text-sm text-mist">${esc(p.ai || "TellPC")} · ${l.online ? "online now" : ago(p.lastSeen)}</div></div>
            ${l.approval ? `<span class="pill-busy">Needs you</span>` : statusPill(l)}
          </button>`;
        })
        .join("")
    : `<div class="card p-6 text-center"><div class="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-violet/15 text-violet ring-1 ring-violet/30">${icon("monitor", "h-6 w-6")}</div>
        <p class="mt-3 font-semibold">No PCs yet</p>
        <p class="mt-1 text-sm text-mist">Install TellPC on your PC and choose <b class="text-white">Pair a phone</b>. Then scan the code it shows.</p>
        <button class="btn-primary mt-4 inline-flex items-center gap-2" data-action="scan">${icon("scan")}Scan pairing code</button></div>`;
  return `<div class="flex min-h-[100dvh] flex-col">${topbar(
    `${logo}<div class="text-lg font-semibold">Tell<span class="text-violet">PC</span></div>`,
    iconButton("settings", "settings", "Settings"),
  )}
    <main class="flex-1 space-y-3 px-4 py-5 fade-in">
      <div class="flex items-end justify-between"><div><p class="kicker">Your PCs</p><h1 class="mt-1 text-2xl font-semibold">Which PC?</h1></div>
      ${relayState === "online" ? "" : `<span class="pill-off"><span class="dot bg-mist pulse"></span>Connecting</span>`}</div>
      ${cards}
      <button class="card mt-2 flex w-full items-center gap-3 p-4 text-left text-sm text-mist transition active:scale-[0.99]" data-action="scan">
        <span class="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-violet/15 text-violet ring-1 ring-violet/30">${icon("scan")}</span>
        <div><b class="text-white">Add a PC</b><div>Open TellPC on that PC, choose Pair a phone, then tap here to scan its code.</div></div></button>
    </main></div>`;
}

function pairView() {
  const p = pending || {};
  const sent = p.key && !p.failed;
  return `<div class="flex min-h-[100dvh] flex-col">${topbar(`${logo}<div class="font-semibold">Pair with your PC</div>`)}
    <main class="flex flex-1 flex-col justify-center px-5 py-8 fade-in">
      <div class="mx-auto grid h-16 w-16 place-items-center rounded-3xl bg-violet/15 text-violet ring-1 ring-violet/30">${icon("link", "h-7 w-7")}</div>
      <h1 class="mt-6 text-center text-2xl font-semibold">Connect this phone</h1>
      <p class="mt-2 text-center text-mist">Give it a name. Your PC shows it when it asks you to confirm.</p>
      ${sent ? "" : iphoneTip()}
      <label class="mt-8 block"><span class="label">Phone name</span>
        <input class="field text-base" id="phone-name" maxlength="40" autocomplete="off" value="${esc(phoneName || "My phone")}" ${sent ? "disabled" : ""} /></label>
      <button class="btn-primary mt-4 w-full py-3 text-base" data-action="pair" ${sent ? "disabled" : ""}>${sent ? "Waiting for your PC…" : "Pair"}</button>
      ${p.status ? `<p class="mt-4 flex items-center justify-center gap-2 text-center text-sm ${p.failed ? "text-amber" : "text-mist"}">${sent ? `<span class="dot bg-violet pulse"></span>` : ""}${esc(p.status)}</p>` : ""}
      ${pcs.length ? `<button class="btn-ghost mx-auto mt-6" data-action="cancel-pair">Cancel</button>` : ""}
    </main></div>`;
}

function settingsView() {
  return `<div class="flex min-h-[100dvh] flex-col">${topbar(`${iconButton("back", "home", "Back")}<div class="font-semibold">Settings</div>`)}
    <main class="flex-1 space-y-4 px-4 py-5 fade-in">
      <div class="card p-4"><label><span class="label">This phone's name</span><input class="field" id="settings-name" maxlength="40" value="${esc(phoneName)}" placeholder="My phone" /></label>
        <p class="mt-2 text-xs text-mist">Used the next time you pair. Rename it on a PC under Devices.</p>
        <button class="btn-ghost mt-3" data-action="save-name">Save</button></div>
      <div class="card divide-y divide-line">${
        pcs
          .map(
            (p) => `<div class="flex items-center gap-3 p-4"><div class="min-w-0 flex-1"><div class="truncate font-medium">${esc(p.name)}</div><div class="text-xs text-mist">${esc(p.version ? "TellPC " + p.version : "")}</div></div>
          <button class="btn-ghost py-1.5 text-[#ffb4b6]" data-action="forget" data-id="${esc(p.id)}">Remove</button></div>`,
          )
          .join("") || `<p class="p-4 text-sm text-mist">No PCs paired.</p>`
      }</div>
      <div class="card p-4 text-sm text-mist"><b class="text-white">Voice:</b> hold the microphone button and speak. Your words are turned into text by this phone's speech recognition (Google on Android, Apple on iPhone), then sent to your PC encrypted.</div>
      <p class="text-center text-xs text-mist">TellPC · end-to-end encrypted · <span class="select-all">${esc(myId?.slice(0, 8) || "")}</span></p>
    </main></div>`;
}

function sessionView() {
  const p = pcById(current);
  const l = liveOf(current);
  const feed = l.feed
    .map((f) => {
      if (f.kind === "you") return `<li class="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-gradient-to-br from-violet to-indigo px-3.5 py-2.5">${esc(f.text)}</li>`;
      if (f.kind === "answer") return `<li class="max-w-[90%] rounded-2xl rounded-bl-md bg-white/[0.07] px-3.5 py-2.5">${formatted(f.text)}</li>`;
      if (f.kind === "error") return `<li class="rounded-2xl bg-rose/15 px-3.5 py-2.5 text-[#ffb4b6]">${esc(f.text)}</li>`;
      if (f.kind === "action") return `<li class="px-1 text-sm text-amber">${esc(f.text)}</li>`;
      return `<li class="px-1 text-sm text-mist">${esc(f.text)}</li>`;
    })
    .join("");
  // Fixed, easy first requests, so anyone can try TellPC in one tap.
  const chips = [
    `<button class="flex shrink-0 items-center gap-1.5 rounded-full bg-white/5 px-3 py-1.5 text-sm text-mist ring-1 ring-white/10 active:bg-white/10" data-action="screen">${icon("camera", "h-4 w-4")}Show my screen</button>`,
    ...STARTERS.map(
        (t) =>
          `<button class="shrink-0 rounded-full bg-white/5 px-3 py-1.5 text-sm text-mist ring-1 ring-white/10 active:bg-white/10" data-action="chip" data-value="${esc(t)}">${esc(t.length > 34 ? t.slice(0, 33) + "…" : t)}</button>`,
      ),
  ].join("");
  const dropdown = menu
    ? `<div class="absolute right-4 top-full z-40 mt-2 w-60 overflow-hidden rounded-2xl bg-ink-3 py-1 shadow-2xl ring-1 ring-white/10" data-menu role="menu">
        <button class="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/5" data-action="screen" role="menuitem">${icon("refresh", "h-4 w-4 text-mist")}Refresh screen</button>
        <button class="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/5" data-action="clear" role="menuitem">${icon("eraser", "h-4 w-4 text-mist")}Clear conversation</button>
        <div class="my-1 border-t border-line"></div>
        <button class="flex w-full items-center gap-3 px-4 py-3 text-left text-[#ffb4b6] hover:bg-white/5" data-action="forget" data-id="${esc(p.id)}" role="menuitem">${icon("trash", "h-4 w-4")}Remove this PC</button>
      </div>`
    : "";
  return `<div class="app-frame fixed inset-x-0 top-0 flex flex-col overflow-hidden">
    ${topbar(
      `${iconButton("back", "home", "All PCs")}
       <div class="min-w-0"><div class="truncate font-semibold">${esc(p.name)}</div><div class="truncate text-xs text-mist">${esc(p.ai || "")}</div></div>`,
      `${statusPill(l)}${iconButton("more", "menu", "More", `aria-expanded="${menu}" data-menu`)}`,
      dropdown,
    )}
    <section class="shrink-0 px-4 pt-3">
      <button class="card relative block h-[26dvh] w-full overflow-hidden bg-black" data-action="screen" aria-label="Refresh the screenshot">
        ${
          l.shot
            ? `<img src="${l.shot}" alt="Your PC's screen" class="absolute inset-0 h-full w-full object-contain" /><span class="absolute bottom-2 right-2 rounded-lg bg-black/70 px-2 py-0.5 text-xs">${new Date(l.shotAt).toLocaleTimeString()} · tap to refresh</span>`
            : `<div class="flex h-full items-center justify-center gap-2 text-sm text-mist">${icon("camera", "h-4 w-4")}Tap to see your PC's screen</div>`
        }
      </button>
    </section>
    <ol id="feed" class="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-3">
      ${feed || `<li class="py-6 text-center text-sm text-mist">Tell ${esc(p.name)} what to do, by typing or holding the microphone. It asks you before anything important.</li>`}
      ${l.approval ? `<li>${approvalCard(l.approval)}</li>` : ""}
    </ol>
    <footer class="relative shrink-0 border-t border-line bg-ink/90 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl">
      <div data-key="listening">${listening ? listeningPanel() : ""}</div>
      <div class="mb-3 h-11" data-key="actions">${l.busy ? `<button class="btn-danger h-11 w-full !py-0" data-action="stop">Stop</button>` : `<div class="-mx-4 flex h-11 items-center gap-2 overflow-x-auto px-4">${chips}</div>`}</div>
      <form class="flex items-center gap-2" data-form="ask" data-key="ask-form">
        <input id="ask" class="field flex-1 text-base" placeholder="Tell your PC what to do…" autocomplete="off" maxlength="2000" enterkeyhint="send" />
        <button type="submit" class="grid h-12 w-12 shrink-0 place-items-center rounded-xl bg-white/5 text-white ring-1 ring-white/10 transition active:scale-95" aria-label="Send">${icon("send")}</button>
        <button type="button" class="mic grid h-12 w-12 shrink-0 place-items-center rounded-xl ring-1 transition ${listening ? "scale-110 bg-gradient-to-br from-violet to-indigo text-white ring-white/30 shadow-[0_8px_24px_-8px_rgb(124_108_255/0.9)]" : "bg-gradient-to-br from-violet to-indigo text-white ring-white/15 shadow-[0_8px_24px_-10px_rgb(124_108_255/0.9)]"}" data-mic aria-label="Hold to talk">${icon("mic")}</button>
      </form>
    </footer>
  </div>`;
}

function listeningPanel() {
  return `<div class="absolute inset-x-4 bottom-full mb-3 overflow-hidden rounded-2xl bg-gradient-to-br from-violet to-indigo p-4 shadow-[0_20px_50px_-15px_rgb(79_70_229/0.9)] ring-1 ring-white/15" role="status">
    <div class="flex items-center justify-between text-sm">
      <span class="flex items-center gap-2 font-semibold"><span class="h-2 w-2 rounded-full bg-white pulse"></span>Listening</span>
      <span class="text-white/75">Release to send</span>
    </div>
    <canvas id="voice-meter" class="mt-3 block h-12 w-full" aria-hidden="true"></canvas>
    <p class="mt-2 min-h-[1.25rem] text-[15px] leading-snug ${heard ? "text-white" : "text-white/60"}">${esc(heard || "Start speaking…")}</p>
  </div>`;
}

function approvalCard(a) {
  const items = Array.isArray(a.items) ? a.items : (a.steps || []).map((text) => ({ text }));
  const isJpeg = (v) => typeof v === "string" && v.startsWith("data:image/jpeg;base64,");
  const frac = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5);
  return `<div class="rounded-2xl bg-amber/[0.07] p-4 ring-2 ring-amber/70" role="alertdialog">
    <div class="font-semibold">Allow this on your PC?</div>
    ${Array.isArray(a.reasons) && a.reasons.length ? `<div class="mt-1 text-sm font-semibold text-amber">${esc(a.reasons.join(" "))}</div>` : ""}
    <ul class="mt-3 space-y-3 text-sm">${items
      .map(
        (i) => `<li>${esc(i.text)}${
          i.picture && isJpeg(i.picture.image)
            ? `<div class="relative mt-2 overflow-hidden rounded-xl ring-1 ring-line"><img src="${i.picture.image}" alt="Where it will click" width="420" height="260" class="block h-auto w-full" />
              <span class="absolute -ml-4 -mt-4 h-8 w-8 rounded-full border-[3px] border-amber shadow-[0_0_0_2px_rgba(0,0,0,.6)]" data-fx="${frac(i.picture.fx)}" data-fy="${frac(i.picture.fy)}"></span></div>`
            : ""
        }</li>`,
      )
      .join("")}</ul>
    ${a.window ? `<p class="mt-3 rounded-xl bg-amber/10 px-3 py-2 text-sm text-[#ffd79a]">Typing goes to: ${esc(a.window)}</p>` : ""}
    <div class="mt-4 grid grid-cols-2 gap-2"><button class="btn-ghost py-3" data-action="deny">Deny</button><button class="btn-primary py-3" data-action="allow">Allow</button></div>
  </div>`;
}

// Only **bold** and `code` from the model's reply, escaped first.
function formatted(text) {
  return esc(text)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`\n]+)`/g, '<code class="rounded bg-white/10 px-1">$1</code>');
}

// ---------- voice: hold to talk ----------
// The phone's own speech recognition (Google on Android, Apple on iPhone)
// turns speech into text. Only the text goes to the PC, encrypted.

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let listening = false;
let heard = "";
let recognition = null;
let finalText = "";
let cancelled = false;

// Phones let only one thing use the microphone at a time: if the voice meter
// opened its own microphone stream, speech recognition would hear nothing.
// Desktop Chrome can share one stream between them (start(track)); on phones
// the meter follows the recognizer's own sound and speech events instead.
const ua = navigator.userAgent;
const SHARED_TRACK = !/Android|iPhone|iPad|Mobile/i.test(ua) && Number((ua.match(/Chrome\/(\d+)/) || [])[1]) >= 133;

async function micReady() {
  // The first time, ask for the microphone on its own: the permission prompt
  // would otherwise interrupt the hold and lose what was said.
  try {
    const state = (await navigator.permissions?.query({ name: "microphone" }))?.state;
    if (state !== "prompt") return true;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    toast("Microphone is on. Hold the button and speak.");
    return false;
  } catch (e) {
    if (e?.name === "NotAllowedError") {
      toast("Allow the microphone for this page to use voice.", "error");
      return false;
    }
    return true; // no Permissions API (older Safari): let the recognizer ask
  }
}

async function startListening() {
  if (!Recognition) return toast("Voice needs Chrome on Android or Safari on iPhone. You can still type.", "error");
  if (listening || !current) return;
  if (liveOf(current).busy) return toast("Your PC is still working. Wait, or tap Stop.");
  listening = true; // set before any await, so a quick release is still seen
  released = false;
  if (!(await micReady())) {
    listening = false;
    return render();
  }
  heard = "";
  finalText = "";
  cancelled = false;
  navigator.vibrate?.(15);
  recognition = new Recognition();
  recognition.lang = navigator.language || "en-US";
  recognition.interimResults = true;
  recognition.continuous = true;
  recognition.onresult = (e) => {
    let interim = "";
    finalText = "";
    for (const r of e.results) (r.isFinal ? (finalText += r[0].transcript) : (interim += r[0].transcript));
    const next = (finalText + " " + interim).trim();
    if (meter && !meter.analyser) meter.boost = Math.min(1, meter.boost + 0.08 * Math.max(1, next.length - heard.length));
    heard = next;
    render();
  };
  recognition.onsoundstart = recognition.onspeechstart = () => meter && (meter.speaking = true);
  recognition.onsoundend = recognition.onspeechend = () => meter && (meter.speaking = false);
  recognition.onerror = (e) => {
    cancelled = true; // the error message is enough; don't also say "didn't catch that"
    if (e.error === "not-allowed" || e.error === "service-not-allowed")
      toast("Allow the microphone for this page to use voice.", "error");
    else if (e.error === "audio-capture") toast("Another app is using the microphone. Close it and try again.", "error");
    else if (e.error === "network") toast("Voice needs an internet connection on your phone.", "error");
    else if (e.error !== "aborted" && e.error !== "no-speech") toast("Voice stopped: " + e.error, "error");
    else if (e.error === "no-speech") toast("Didn't hear anything. Hold the button while you speak.");
  };
  recognition.onend = () => {
    stopMeter();
    const text = (finalText || heard).trim();
    listening = false;
    heard = "";
    recognition = null;
    render();
    if (cancelled) return;
    if (text) ask(text);
    else toast("Didn't catch that. Hold the button while you speak.");
  };
  levels = new Array(BARS).fill(0);
  try {
    const track = SHARED_TRACK ? await openMeterStream() : null;
    if (!meter) meter = { speaking: false, boost: 0, smooth: 0, frame: 0 };
    track ? recognition.start(track) : recognition.start();
  } catch {
    stopMeter();
    try {
      recognition.start();
      meter = { speaking: false, boost: 0, smooth: 0, frame: 0 };
    } catch {
      listening = false;
      recognition = null;
      return render();
    }
  }
  render();
  drawMeter();
  if (released) stopListening(); // let go while the microphone was starting
}

// The meter: a scrolling row of dots whose height follows your voice.
// Silence draws a flat line of dots. Nothing here is stored or sent.
const BARS = 36;
let levels = new Array(BARS).fill(0);
let meter = null; // { stream?, context?, analyser?, data?, speaking, boost, smooth, frame }
let released = false;

async function openMeterStream() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  context.createMediaStreamSource(stream).connect(analyser);
  meter = { stream, context, analyser, data: new Float32Array(analyser.fftSize), speaking: false, boost: 0, smooth: 0, frame: 0 };
  return stream.getAudioTracks()[0];
}

function drawMeter() {
  if (!listening) return;
  if (meter) {
    let level;
    if (meter.analyser) {
      meter.analyser.getFloatTimeDomainData(meter.data);
      let sum = 0;
      for (const v of meter.data) sum += v * v;
      const rms = Math.sqrt(sum / meter.data.length);
      // Speech sits around 0.01–0.2 RMS; map it onto 0–1 with a gentle curve.
      level = Math.min(1, Math.max(0, (Math.log10(rms + 1e-4) + 2.6) / 2));
    } else {
      // Phones: follow the recognizer. Flat until it hears sound, livelier
      // as words arrive, settling back down when you pause.
      meter.boost *= 0.94;
      const t = performance.now() / 1000;
      const wobble = 0.5 + 0.5 * Math.sin(t * 9.1) * Math.sin(t * 3.7 + 1);
      level = meter.speaking ? Math.min(1, 0.18 + 0.35 * wobble + 0.5 * meter.boost) : 0.6 * meter.boost * wobble;
    }
    meter.smooth = meter.smooth * 0.6 + level * 0.4;
    if (++meter.frame % 3 === 0) levels = [...levels.slice(1), meter.smooth];
  }
  const canvas = document.getElementById("voice-meter");
  if (canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const dot = 4;
    const step = w / BARS;
    levels.forEach((l, i) => {
      const bar = Math.max(dot, l * h);
      const x = i * step + (step - dot) / 2;
      g.globalAlpha = 0.45 + 0.55 * (i / BARS); // newer on the right, brighter
      g.fillStyle = "#ffffff";
      g.beginPath();
      g.roundRect(x, (h - bar) / 2, dot, bar, dot / 2);
      g.fill();
    });
  }
  requestAnimationFrame(drawMeter);
}

function stopMeter() {
  meter?.stream?.getTracks().forEach((t) => t.stop());
  meter?.context?.close().catch(() => {});
  meter = null;
}

function stopListening(cancel = false) {
  if (!listening) return;
  if (!recognition) {
    released = true; // still starting: stop as soon as it has
    return;
  }
  cancelled = cancel;
  recognition.stop();
}

root.addEventListener("pointerdown", (e) => {
  if (!e.target.closest("[data-mic]")) return;
  e.preventDefault();
  startListening();
});
// Letting go anywhere sends. A cancelled touch (the page scrolled, or a
// system prompt appeared) still sends what was heard rather than losing it.
for (const type of ["pointerup", "pointercancel", "touchend", "touchcancel"])
  window.addEventListener(type, () => listening && stopListening(), { capture: true });
root.addEventListener("contextmenu", (e) => e.target.closest("[data-mic]") && e.preventDefault());

// ---------- scanning a pairing code ----------
// The camera view lives outside the redrawn page, so presence updates never
// interrupt it. Frames are read on the phone and never leave it.

let scanner = null; // { el, stream, detector, timer, canvas }

async function openScanner() {
  if (scanner) return;
  if (!navigator.mediaDevices?.getUserMedia) return toast("This browser can't use the camera. Scan the code with your camera app instead.", "error");
  const el = document.createElement("div");
  el.className = "fixed inset-0 z-50 flex flex-col bg-ink";
  el.innerHTML = `
    <div class="flex items-center gap-3 px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))]">
      <div class="font-semibold">Scan pairing code</div>
      <button class="ml-auto grid h-10 w-10 place-items-center rounded-xl text-mist ring-1 ring-white/10" data-scan-close aria-label="Close">${icon("close")}</button></div>
    <div class="relative flex-1 overflow-hidden">
      <video class="absolute inset-0 h-full w-full object-cover" playsinline muted autoplay></video>
      <div class="absolute inset-0 grid place-items-center">
        <div class="scan-frame aspect-square w-2/3 max-w-xs rounded-3xl ring-2 ring-white/90"></div></div></div>
    <p class="px-6 pb-[max(20px,env(safe-area-inset-bottom))] pt-4 text-center text-sm text-mist" data-scan-hint>Point your camera at the code on your PC's TellPC window.</p>`;
  document.body.append(el);
  scanner = { el, stream: null, detector: null, timer: 0, canvas: document.createElement("canvas") };
  el.querySelector("[data-scan-close]").addEventListener("click", closeScanner);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    if (!scanner) return stream.getTracks().forEach((t) => t.stop());
    scanner.stream = stream;
    const video = el.querySelector("video");
    video.srcObject = stream;
    await video.play().catch(() => {});
    scanner.detector = await qrDetector();
    scanFrame();
  } catch (e) {
    closeScanner();
    toast(e?.name === "NotAllowedError" ? "Allow the camera for this page to scan the code." : "Couldn't start the camera. Scan the code with your camera app instead.", "error");
  }
}

// The browser's own QR reader where there is one (Chrome on Android), and
// the bundled jsQR where there isn't (Safari on iPhone).
async function qrDetector() {
  try {
    if ("BarcodeDetector" in window && (await BarcodeDetector.getSupportedFormats()).includes("qr_code")) {
      const detector = new BarcodeDetector({ formats: ["qr_code"] });
      return async (video) => (await detector.detect(video))[0]?.rawValue;
    }
  } catch {}
  if (!window.jsQR)
    await new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/app/vendor/jsQR.js";
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  return (video) => {
    const { canvas } = scanner;
    const scale = Math.min(1, 720 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    if (!canvas.width) return null;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    g.drawImage(video, 0, 0, canvas.width, canvas.height);
    const img = g.getImageData(0, 0, canvas.width, canvas.height);
    return window.jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data;
  };
}

async function scanFrame() {
  if (!scanner) return;
  const video = scanner.el.querySelector("video");
  let text = null;
  if (video.readyState >= 2) text = await Promise.resolve(scanner.detector(video)).catch(() => null);
  if (!scanner) return;
  if (text) {
    const at = text.indexOf("#p=");
    let link = null;
    try {
      if (at >= 0) link = readPairLink(text.slice(at + 3));
    } catch {}
    if (link) {
      navigator.vibrate?.(30);
      closeScanner();
      return startPair(link);
    }
    scanner.el.querySelector("[data-scan-hint]").textContent = "That isn't a TellPC pairing code. Open TellPC on your PC and choose Pair a phone.";
  }
  scanner.timer = setTimeout(scanFrame, 180);
}

function closeScanner() {
  if (!scanner) return;
  clearTimeout(scanner.timer);
  scanner.stream?.getTracks().forEach((t) => t.stop());
  scanner.el.remove();
  scanner = null;
}

// The suggestions above the keyboard: simple requests that work on any PC.
const STARTERS = [
  "Open Notepad and type hello",
  "Open Paint and draw a smiley face",
  "Open Calculator and do 25 × 4",
  "Show my Downloads folder",
  "Search the weather in Chrome",
];

// ---------- actions ----------

async function ask(text) {
  const l = liveOf(current);
  if (l.busy) return toast("Your PC is still working. Wait, or tap Stop.");
  if (!(await send(current, { t: "command", id: Math.random().toString(36).slice(2, 10), text }))) return;
  const input = document.getElementById("ask");
  if (input) input.value = "";
  line(current, "you", text);
  render();
  stickToBottom = true;
}

root.addEventListener("submit", (e) => {
  if (e.target.dataset.form !== "ask") return;
  e.preventDefault();
  const input = document.getElementById("ask");
  const text = input.value.trim();
  if (text) ask(text);
});

root.addEventListener("click", async (e) => {
  // A tap outside the open menu closes it.
  if (menu && !e.target.closest("[data-menu]")) {
    menu = false;
    render();
  }
  const t = e.target.closest("[data-action]");
  if (!t) return;
  const { action, id } = t.dataset;
  const l = current && liveOf(current);
  switch (action) {
    case "open":
      return show("session", id);
    case "home":
      return show("home");
    case "install-app":
      if (installPrompt) {
        installPrompt.prompt();
        const { outcome } = await installPrompt.userChoice.catch(() => ({}));
        installPrompt = null;
        if (outcome === "accepted") return dismissInstall();
      }
      installSheet = false;
      return render();
    case "install-later":
      return dismissInstall();
    case "scan":
      openScanner();
      break;
    case "settings":
      return show("settings");
    case "menu":
      menu = !menu;
      return render();
    case "screen":
      menu = false;
      return send(current, { t: "screenshot" });
    case "clear":
      l.feed = [];
      menu = false;
      return render();
    case "stop":
      return send(current, { t: "stop" });
    case "chip":
      return t.dataset.value === "__screen" ? send(current, { t: "screenshot" }) : ask(t.dataset.value);
    case "allow":
    case "deny": {
      if (!l?.approval) return;
      const pc = current;
      const { aid } = l.approval;
      if (!(await send(pc, { t: "answer", aid, allow: action === "allow" }))) return;
      line(pc, "status", action === "allow" ? "You allowed it." : "You denied it.");
      if (l.approval?.aid === aid) l.approval = null;
      return render();
    }
    case "pair": {
      const name = document.getElementById("phone-name").value.trim().slice(0, 40) || "My phone";
      return pair(name);
    }
    case "cancel-pair":
      pending = null;
      history.replaceState(null, "", location.pathname);
      return show("home");
    case "save-name":
      phoneName = document.getElementById("settings-name").value.trim().slice(0, 40);
      await save("phoneName", phoneName);
      return toast("Saved.");
    case "forget": {
      const p = pcById(id);
      if (!p || !confirm(`Remove ${p.name} from this phone? You'll need to scan its code again to reconnect.`)) return;
      pcs = pcs.filter((x) => x.id !== id);
      channels.delete(id);
      live.delete(id);
      await save("pcs", pcs);
      await remove("history:" + id);
      return show("home", null);
    }
  }
});

boot().catch((e) => {
  message = "TellPC couldn't start: " + e.message;
  show("message");
});
