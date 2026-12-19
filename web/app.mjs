// The phone side of TellPC. It holds this phone's keys, talks to the PC
// through the relay with end-to-end encryption, and shows what the PC does.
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

const $ = (id) => document.getElementById(id);
const views = ["message", "setup", "pair", "main"];

function show(view, message) {
  for (const v of views) $("view-" + v).hidden = v !== view;
  if (message) $("message-text").textContent = message;
}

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
let pc = null; // { id, k, name }
let channel = null;
let pending = null; // pairing in progress
let busy = false;
let currentApproval = null;

const relayUrl = () => (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/relay";

async function boot() {
  if (!window.isSecureContext || !globalThis.crypto?.subtle)
    return show(
      "message",
      "Open TellPC over HTTPS. Browsers only allow its encryption on secure pages (or on localhost).",
    );
  navigator.serviceWorker?.register("/app/sw.js", { scope: "/app/" }).catch(() => {});

  identity = await load("identity");
  if (!identity) {
    identity = await createIdentity(false);
    await save("identity", identity);
  }
  myId = await identityId(identity);
  pc = (await load("pc")) || null;

  relay = new RelayClient(relayUrl(), identity, {
    onMessage: (from, body) => onMessage(from, body).catch(() => {}),
    onState: onRelayState,
    onOffline: (id) => pc && id === pc.id && setPcState("offline"),
    onPresence: (online) => pc && setPcState(online[pc.id] ? (busy ? "busy" : "online") : "offline"),
  });
  await relay.start();
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && relay.wake());
  // A pairing link opened while the app is already showing changes only the hash.
  window.addEventListener("hashchange", () => location.hash.startsWith("#p=") && location.reload());

  if (location.hash.startsWith("#p=")) {
    try {
      return showPair(readPairLink(location.hash.slice(3)));
    } catch (e) {
      history.replaceState(null, "", location.pathname);
      return show("message", e.message);
    }
  }
  if (!pc) return show("setup");
  await openMain();
}

function onRelayState(state) {
  $("elsewhere").hidden = state !== "replaced";
  if (state === "replaced") {
    if (pc) setPcState("elsewhere");
    return;
  }
  if (state === "online") {
    if (pending) sendPair();
    if (pc && channel) {
      relay.presence([pc.id]);
      send({ t: "hello" });
    }
  } else if (pc) setPcState("connecting");
}

async function onMessage(from, body) {
  if (!body || body.kind !== "msg" || typeof body.x !== "string") return;
  if (pending && from === pending.link.id) return onPairReply(body.x);
  if (!pc || from !== pc.id || !channel) return;
  const m = await channel.receive(body.x);
  handle(m);
}

// ---------- pairing ----------

function showPair(link) {
  show("pair");
  $("pair-go").onclick = async () => {
    const name = $("pair-name").value.trim().slice(0, 40) || "My phone";
    $("pair-go").disabled = true;
    $("pair-status").textContent = "Contacting your PC…";
    const key = await pairKey(identity, fromB64(link.k), myId, link.id);
    pending = { link, key, name, channel: new Channel(key, myId, link.id) };
    sendPair();
    pending.timer = setTimeout(() => {
      $("pair-status").textContent =
        "No answer. Make sure the pairing window is still open on your PC, then try again.";
      $("pair-go").disabled = false;
      pending = null;
    }, 120000);
  };
}

async function sendPair() {
  if (!pending || pending.sent || !relay.ready) return;
  const { link, key, name } = pending;
  const x = await seal(key, myId, link.id, { secret: link.s, name });
  if (relay.send(link.id, { kind: "pair", k: toB64(await rawPublic(identity.agree)), x })) {
    pending.sent = true;
    $("pair-status").textContent = "Now confirm on your PC.";
  }
}

async function onPairReply(x) {
  const m = await pending.channel.receive(x);
  clearTimeout(pending.timer);
  if (m.t === "pair-denied") {
    $("pair-status").textContent = "Your PC said no. You can try again.";
    $("pair-go").disabled = false;
    pending = null;
    return;
  }
  if (m.t !== "paired") return;
  pc = { id: pending.link.id, k: pending.link.k, name: String(m.pc || "Your PC").slice(0, 60) };
  channel = pending.channel;
  pending = null;
  await save("pc", pc);
  history.replaceState(null, "", location.pathname);
  await openMain(channel);
}

// ---------- remote control ----------

async function openMain(existing) {
  channel = existing || new Channel(await pairKey(identity, fromB64(pc.k), myId, pc.id), myId, pc.id);
  $("pc-name").textContent = pc.name;
  $("settings-pc").textContent = pc.name;
  show("main");
  if (relay.ready) {
    relay.presence([pc.id]);
    send({ t: "hello" });
  }
}

async function send(message) {
  if (!channel) return false;
  const x = await channel.send(message);
  if (!relay.send(pc.id, { kind: "msg", x })) {
    line("error", "Not connected. Trying again…");
    return false;
  }
  return true;
}

function setPcState(state) {
  const dot = $("pc-dot");
  dot.className = "dot " + (state === "online" || state === "busy" ? state : "");
  $("pc-state").textContent =
    {
      online: "Online",
      busy: "Working…",
      offline: "PC is offline",
      connecting: "Connecting…",
      elsewhere: "Open in another tab",
    }[state] || state;
}

function setBusy(value) {
  busy = value;
  $("stop").hidden = !value;
  setPcState(value ? "busy" : "online");
}

function handle(m) {
  switch (m.t) {
    case "status":
      pc.name = m.pc || pc.name;
      $("pc-name").textContent = pc.name;
      setBusy(!!m.busy);
      if (!m.enabled) line("error", "Remote control is turned off on the PC.");
      break;
    case "job":
      if (m.state === "started") setBusy(true);
      else setBusy(false);
      break;
    case "event":
      showEvent(m.event || {});
      break;
    case "approval":
      showApproval(m);
      break;
    case "approval-closed":
      if (currentApproval === m.aid) hideApproval();
      break;
    case "screenshot":
      showShot(m.image, m.at);
      break;
    case "rejected":
      line("error", m.reason || "The PC refused the request.");
      break;
    case "error":
      line("error", m.message || "Something went wrong on the PC.");
      break;
  }
}

let lastStatus = null;
function showEvent(event) {
  if (event.type === "status") {
    const text = String(event.text || "");
    // Streamed replies grow; replace the line instead of adding one per word.
    if (lastStatus && text.startsWith(lastStatus.dataset.text)) {
      lastStatus.textContent = text;
      lastStatus.dataset.text = text;
      return;
    }
    lastStatus = line("status", text);
    lastStatus.dataset.text = text;
    return;
  }
  const streamed = lastStatus;
  lastStatus = null;
  if (event.type === "action")
    line("action", "→ " + (event.steps || []).map((s) => s.action + (s.text ? ` “${s.text}”` : "")).join(", "));
  else if (event.type === "done") {
    // The answer usually arrived as streamed status text. Show it once.
    if (streamed && streamed.dataset.text.trim() === String(event.text || "").trim()) streamed.remove();
    line("answer", event.text || "Done", true);
  } else if (event.type === "error") line("error", event.message || "That didn't work.");
}

// Only **bold** and `code` from the model's reply, built as nodes, never as HTML.
function formatted(text) {
  const out = document.createDocumentFragment();
  for (const part of String(text).split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g)) {
    if (/^\*\*[^*\n]+\*\*$/.test(part)) {
      const b = document.createElement("strong");
      b.textContent = part.slice(2, -2);
      out.append(b);
    } else if (/^`[^`\n]+`$/.test(part)) {
      const c = document.createElement("code");
      c.textContent = part.slice(1, -1);
      out.append(c);
    } else if (part) out.append(part);
  }
  return out;
}

function line(kind, text, rich = false) {
  const li = document.createElement("li");
  li.className = kind;
  if (rich) li.append(formatted(text));
  else li.textContent = text;
  $("feed").append(li);
  li.scrollIntoView({ block: "end" });
  return li;
}

const isJpeg = (v) => typeof v === "string" && v.startsWith("data:image/jpeg;base64,");
const fraction = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5);

function showApproval(m) {
  currentApproval = m.aid;
  const list = $("approval-steps");
  const items = Array.isArray(m.items) ? m.items : (m.steps || []).map((text) => ({ text }));
  list.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement("li");
      li.append(String(item.text || ""));
      if (item.picture && isJpeg(item.picture.image)) {
        // Where the click lands, with a ring on the exact spot.
        const frame = document.createElement("div");
        frame.className = "target";
        const img = document.createElement("img");
        img.src = item.picture.image;
        img.alt = "Where it will click";
        const ring = document.createElement("span");
        ring.className = "ring";
        ring.style.left = fraction(item.picture.fx) * 100 + "%";
        ring.style.top = fraction(item.picture.fy) * 100 + "%";
        frame.append(img, ring);
        li.append(frame);
      }
      return li;
    }),
  );
  const reasons = Array.isArray(m.reasons) ? m.reasons.map(String).join(" ") : "";
  $("approval-reason").hidden = !reasons;
  $("approval-reason").textContent = reasons;
  $("approval-window").hidden = !m.window;
  $("approval-window").textContent = m.window ? "Typing goes to: " + m.window : "";
  $("approval").hidden = false;
  $("approval").scrollIntoView({ block: "end" });
  navigator.vibrate?.(200);
}
function hideApproval() {
  currentApproval = null;
  $("approval").hidden = true;
}
function answer(allow) {
  if (!currentApproval) return;
  send({ t: "answer", aid: currentApproval, allow });
  line("status", allow ? "You allowed it." : "You denied it.");
  hideApproval();
}

function showShot(image, at) {
  if (typeof image !== "string" || !image.startsWith("data:image/jpeg;base64,")) return;
  $("shot").src = image;
  $("shot").hidden = false;
  $("shot-refresh").hidden = true;
  $("shot-time").hidden = false;
  $("shot-time").textContent = new Date(at || Date.now()).toLocaleTimeString();
}

// ---------- controls ----------

$("ask").addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = $("text").value.trim();
  if (!text) return;
  if (busy) return line("error", "Your PC is still working. Wait, or press Stop.");
  line("you", text);
  lastStatus = null;
  if (await send({ t: "command", id: Math.random().toString(36).slice(2, 10), text })) $("text").value = "";
});
$("stop").addEventListener("click", () => send({ t: "stop" }));
$("use-here").addEventListener("click", () => relay.takeOver());
$("allow").addEventListener("click", () => answer(true));
$("deny").addEventListener("click", () => answer(false));
$("shot").addEventListener("click", () => send({ t: "screenshot" }));
$("shot-refresh").addEventListener("click", () => send({ t: "screenshot" }));
$("menu").addEventListener("click", () => $("settings").showModal());
$("settings-close").addEventListener("click", () => $("settings").close());
$("unpair").addEventListener("click", async () => {
  await remove("pc");
  location.reload();
});

boot().catch((e) => show("message", "TellPC couldn't start: " + e.message));
