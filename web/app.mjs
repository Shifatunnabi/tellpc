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
    "fade-in pointer-events-auto w-full max-w-md rounded-2xl px-4 py-3 text-sm shadow-2xl ring-1 " +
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
  show(pcs.length === 1 ? "session" : "home", pcs.length === 1 ? pcs[0].id : null);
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
  pending.timer = setTimeout(() => {
    if (!pending) return;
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
  const m = await pending.channel.receive(x);
  clearTimeout(pending.timer);
  if (m.t === "pair-denied") {
    pending.status = "Your PC said no. You can scan the code again.";
    pending.failed = true;
    return render();
  }
  if (m.t !== "paired") return;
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

// ---------- rendering ----------

function show(next, pcId) {
  view = next;
  if (pcId !== undefined) current = pcId;
  menu = false;
  render();
  if (next === "session") {
    window.scrollTo(0, document.body.scrollHeight);
    if (current) send(current, { t: "hello" }, true);
  }
}

function statusPill(l) {
  if (l.online === false) return `<span class="pill-off"><span class="dot bg-mist"></span>Offline</span>`;
  if (l.online === null) return `<span class="pill-off"><span class="dot bg-mist"></span>Checking…</span>`;
  if (!l.enabled) return `<span class="pill-off"><span class="dot bg-mist"></span>Remote control off</span>`;
  if (l.busy) return `<span class="pill-busy"><span class="dot bg-amber"></span>Working</span>`;
  return `<span class="pill-online"><span class="dot bg-mint"></span>Online</span>`;
}

const logo = `<img src="/app/icon-192.png" width="32" height="32" alt="" class="rounded-xl" />`;

function topbar(left, right = "") {
  return `<header class="sticky top-0 z-20 flex items-center gap-3 border-b border-line bg-ink/85 px-4 pb-3 pt-[max(12px,env(safe-area-inset-top))] backdrop-blur-xl">${left}<div class="ml-auto flex items-center gap-2">${right}</div></header>`;
}

function render() {
  // Redrawing must not lose what someone is typing.
  const active = document.activeElement;
  const keep = active?.id && active.tagName === "INPUT" ? { id: active.id, value: active.value, at: active.selectionStart } : null;
  const typed = Object.fromEntries([...root.querySelectorAll("input[id]")].map((i) => [i.id, i.value]));
  draw();
  for (const [id, value] of Object.entries(typed)) {
    const el = document.getElementById(id);
    if (el && !el.disabled) el.value = value;
  }
  if (keep) {
    const el = document.getElementById(keep.id);
    el?.focus();
    el?.setSelectionRange?.(keep.at, keep.at);
  }
}

function draw() {
  if (view === "loading") root.innerHTML = `<div class="m-auto text-mist">Starting…</div>`;
  else if (view === "message") root.innerHTML = `<div class="m-auto max-w-sm p-6 text-center">${logo}<p class="mt-4 text-mist">${esc(message)}</p></div>`;
  else if (view === "pair") root.innerHTML = pairView();
  else if (view === "settings") root.innerHTML = settingsView();
  else if (view === "session" && pcById(current)) root.innerHTML = sessionView();
  else root.innerHTML = homeView();
  for (const ring of root.querySelectorAll("[data-fx]")) {
    ring.style.left = Number(ring.dataset.fx) * 100 + "%";
    ring.style.top = Number(ring.dataset.fy) * 100 + "%";
  }
}

function homeView() {
  const cards = pcs.length
    ? pcs
        .map((p) => {
          const l = liveOf(p.id);
          return `<button class="card flex w-full items-center gap-4 p-4 text-left transition active:scale-[0.99]" data-action="open" data-id="${esc(p.id)}">
            <div class="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-violet/15 text-2xl ring-1 ring-violet/30">💻</div>
            <div class="min-w-0 flex-1"><div class="truncate font-semibold">${esc(p.name)}</div>
              <div class="truncate text-sm text-mist">${esc(p.ai || "TellPC")} · ${l.online ? "online now" : ago(p.lastSeen)}</div></div>
            ${l.approval ? `<span class="pill-busy">Needs you</span>` : statusPill(l)}
          </button>`;
        })
        .join("")
    : `<div class="card p-6 text-center"><div class="text-4xl">💻</div><p class="mt-3 font-semibold">No PCs yet</p>
        <p class="mt-1 text-sm text-mist">Install TellPC on your PC, choose <b class="text-white">Pair a phone</b>, and scan the code with this phone's camera.</p></div>`;
  return (
    topbar(
      `${logo}<div class="text-lg font-semibold">Tell<span class="text-violet">PC</span></div>`,
      `<button class="btn-ghost px-3 py-2" data-action="settings" aria-label="Settings">⚙︎</button>`,
    ) +
    `<main class="flex-1 space-y-3 px-4 py-5 fade-in">
      <div class="flex items-end justify-between"><div><p class="kicker">Your PCs</p><h1 class="mt-1 text-2xl font-semibold">Which PC?</h1></div>
      ${relayState === "online" ? "" : `<span class="pill-off"><span class="dot bg-mist pulse"></span>Connecting</span>`}</div>
      ${cards}
      <div class="card mt-2 flex items-center gap-3 p-4 text-sm text-mist"><span class="text-xl">➕</span><div><b class="text-white">Add a PC:</b> open TellPC on that PC, choose Pair a phone, and scan the code with your camera.</div></div>
    </main>`
  );
}

function pairView() {
  const p = pending || {};
  const sent = p.key && !p.failed;
  return (
    topbar(`${logo}<div class="font-semibold">Pair with your PC</div>`) +
    `<main class="flex flex-1 flex-col justify-center px-5 py-8 fade-in">
      <div class="mx-auto grid h-16 w-16 place-items-center rounded-3xl bg-violet/15 text-3xl ring-1 ring-violet/30">🔗</div>
      <h1 class="mt-6 text-center text-2xl font-semibold">Connect this phone</h1>
      <p class="mt-2 text-center text-mist">Give it a name. Your PC shows it when it asks you to confirm.</p>
      <label class="mt-8 block"><span class="label">Phone name</span>
        <input class="field text-base" id="phone-name" maxlength="40" autocomplete="off" value="${esc(phoneName || "My phone")}" ${sent ? "disabled" : ""} /></label>
      <button class="btn-primary mt-4 w-full py-3 text-base" data-action="pair" ${sent ? "disabled" : ""}>${sent ? "Waiting for your PC…" : "Pair"}</button>
      ${p.status ? `<p class="mt-4 flex items-center justify-center gap-2 text-center text-sm ${p.failed ? "text-amber" : "text-mist"}">${sent ? `<span class="dot bg-violet pulse"></span>` : ""}${esc(p.status)}</p>` : ""}
      ${pcs.length ? `<button class="btn-ghost mx-auto mt-6" data-action="cancel-pair">Cancel</button>` : ""}
    </main>`
  );
}

function settingsView() {
  return (
    topbar(`<button class="btn-ghost px-3 py-2" data-action="home" aria-label="Back">←</button><div class="font-semibold">Settings</div>`) +
    `<main class="flex-1 space-y-4 px-4 py-5 fade-in">
      <div class="card p-4"><label><span class="label">This phone's name</span><input class="field" id="settings-name" maxlength="40" value="${esc(phoneName)}" placeholder="My phone" /></label>
        <p class="mt-2 text-xs text-mist">Used the next time you pair. Rename it on a PC under Devices.</p>
        <button class="btn-ghost mt-3" data-action="save-name">Save</button></div>
      <div class="card divide-y divide-line">${pcs
        .map(
          (p) => `<div class="flex items-center gap-3 p-4"><div class="min-w-0 flex-1"><div class="truncate font-medium">${esc(p.name)}</div><div class="text-xs text-mist">${esc(p.version ? "TellPC " + p.version : "")}</div></div>
          <button class="btn-ghost py-1.5 text-[#ffb4b6]" data-action="forget" data-id="${esc(p.id)}">Remove</button></div>`,
        )
        .join("") || `<p class="p-4 text-sm text-mist">No PCs paired.</p>`}</div>
      <p class="text-center text-xs text-mist">TellPC · end-to-end encrypted · <span class="select-all">${esc(myId?.slice(0, 8) || "")}</span></p>
    </main>`
  );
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
  const recent = l.history.slice(0, 4);
  const chips = [["📷 Show my screen", "__screen"], ...recent.map((t) => [t, t])]
    .map(([label, value]) => `<button class="shrink-0 rounded-full bg-white/5 px-3 py-1.5 text-sm text-mist ring-1 ring-white/10 active:bg-white/10" data-action="chip" data-value="${esc(value)}">${esc(label.length > 34 ? label.slice(0, 33) + "…" : label)}</button>`)
    .join("");
  return (
    topbar(
      `<button class="btn-ghost px-3 py-2" data-action="home" aria-label="All PCs">←</button>
       <div class="min-w-0"><div class="truncate font-semibold">${esc(p.name)}</div><div class="text-xs text-mist">${esc(p.ai || "")}</div></div>`,
      `${statusPill(l)}<button class="btn-ghost px-3 py-2" data-action="menu" aria-label="More">⋯</button>`,
    ) +
    (menu
      ? `<div class="mx-4 mt-2 card divide-y divide-line fade-in"><button class="w-full p-3 text-left" data-action="screen">Show my PC's screen</button>
          <button class="w-full p-3 text-left" data-action="clear">Clear conversation</button>
          <button class="w-full p-3 text-left text-[#ffb4b6]" data-action="forget" data-id="${esc(p.id)}">Remove this PC</button></div>`
      : "") +
    `<main class="flex-1 space-y-3 px-4 py-4">
      <button class="card relative block w-full overflow-hidden" data-action="screen" aria-label="Refresh the screenshot">
        ${l.shot ? `<img src="${l.shot}" alt="Your PC's screen" class="block w-full" /><span class="absolute bottom-2 right-2 rounded-lg bg-black/60 px-2 py-0.5 text-xs">${new Date(l.shotAt).toLocaleTimeString()} · tap to refresh</span>`
          : `<div class="grid h-32 place-items-center text-sm text-mist">Tap to see your PC's screen</div>`}
      </button>
      <ol class="space-y-2">${feed || `<li class="py-6 text-center text-sm text-mist">Tell ${esc(p.name)} what to do. It asks you before anything important.</li>`}</ol>
      ${l.approval ? approvalCard(l.approval) : ""}
    </main>
    <footer class="sticky bottom-0 border-t border-line bg-ink/90 px-4 pb-[max(12px,env(safe-area-inset-bottom))] pt-3 backdrop-blur-xl">
      ${l.busy ? `<button class="btn-danger mb-3 w-full py-3" data-action="stop">Stop</button>` : `<div class="-mx-4 mb-3 flex gap-2 overflow-x-auto px-4 pb-1">${chips}</div>`}
      <form class="flex gap-2" data-form="ask"><input id="ask" class="field flex-1 text-base" placeholder="Tell your PC what to do…" autocomplete="off" maxlength="2000" enterkeyhint="send" />
      <button class="btn-primary px-5" type="submit">Send</button></form>
    </footer>`
  );
}

function approvalCard(a) {
  const items = Array.isArray(a.items) ? a.items : (a.steps || []).map((text) => ({ text }));
  const isJpeg = (v) => typeof v === "string" && v.startsWith("data:image/jpeg;base64,");
  const frac = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.5);
  return `<div class="fade-in rounded-2xl bg-amber/[0.07] p-4 ring-2 ring-amber/70" role="alertdialog">
    <div class="font-semibold">Allow this on your PC?</div>
    ${Array.isArray(a.reasons) && a.reasons.length ? `<div class="mt-1 text-sm font-semibold text-amber">${esc(a.reasons.join(" "))}</div>` : ""}
    <ul class="mt-3 space-y-3 text-sm">${items
      .map(
        (i) => `<li>${esc(i.text)}${
          i.picture && isJpeg(i.picture.image)
            ? `<div class="relative mt-2 overflow-hidden rounded-xl ring-1 ring-line"><img src="${i.picture.image}" alt="Where it will click" class="block w-full" />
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

// ---------- actions ----------

async function ask(text) {
  const l = liveOf(current);
  if (l.busy) return toast("Your PC is still working. Wait, or tap Stop.");
  if (!(await send(current, { t: "command", id: Math.random().toString(36).slice(2, 10), text }))) return;
  const input = document.getElementById("ask");
  if (input) input.value = "";
  line(current, "you", text);
  l.history = [text, ...l.history.filter((h) => h !== text)].slice(0, 20);
  save("history:" + current, l.history);
  render();
  window.scrollTo(0, document.body.scrollHeight);
}

root.addEventListener("submit", (e) => {
  if (e.target.dataset.form !== "ask") return;
  e.preventDefault();
  const input = document.getElementById("ask");
  const text = input.value.trim();
  if (text) ask(text);
});

root.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-action]");
  if (!t) return;
  const { action, id } = t.dataset;
  const l = current && liveOf(current);
  switch (action) {
    case "open":
      return show("session", id);
    case "home":
      return show("home");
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
    case "deny":
      if (!l?.approval) return;
      send(current, { t: "answer", aid: l.approval.aid, allow: action === "allow" });
      line(current, "status", action === "allow" ? "You allowed it." : "You denied it.");
      l.approval = null;
      return render();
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
