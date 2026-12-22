// The TellPC window: first-run setup, then the dashboard.
// Everything it does goes through window.tellpc (see preload.cjs).
const api = window.tellpc;
const root = document.getElementById("root");

let state = null;
let view = "welcome"; // setup: welcome, ai, pair, done · dashboard: overview, devices, activity, ai, settings, about
let modal = null; // "pair" over the dashboard
let draft = null; // the AI choice being edited
let aiTest = null; // { ok, message }
let models = { ollama: null, custom: null, chatgpt: null };
let busy = {};
let activity = [];
let pairedFrom = 0; // phone count when pairing started, to notice success
let renaming = null;
let confirmRemove = null;

// ---------- helpers ----------

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function ago(iso) {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  return new Date(iso).toLocaleDateString();
}

function toast(message, kind = "error") {
  const el = document.createElement("div");
  el.className =
    "fade-in always pointer-events-auto max-w-sm rounded-xl px-4 py-3 text-sm shadow-2xl ring-1 " +
    (kind === "error" ? "bg-[#2a1215] text-[#ffb4b6] ring-rose/40" : "bg-ink-3 text-white ring-white/10");
  el.textContent = message;
  document.getElementById("toasts").append(el);
  setTimeout(() => el.remove(), 5000);
}

async function run(key, fn) {
  busy[key] = true;
  render();
  try {
    return await fn();
  } catch (e) {
    toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
  } finally {
    busy[key] = false;
    render();
  }
}

const icon = {
  overview: "M3 12l9-8 9 8M5 10v10h14V10",
  devices: "M8 3h8a2 2 0 012 2v14a2 2 0 01-2 2H8a2 2 0 01-2-2V5a2 2 0 012-2zM11 18h2",
  activity: "M3 12h4l3-8 4 16 3-8h4",
  ai: "M12 3l2.5 5.5L20 11l-5.5 2.5L12 19l-2.5-5.5L4 11l5.5-2.5z",
  settings: "M12 15a3 3 0 100-6 3 3 0 000 6zM19 12a7 7 0 00-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 00-2-1.2L14 3h-4l-.5 2.6a7 7 0 00-2 1.2l-2.4-1-2 3.4 2 1.6a7 7 0 000 2.4l-2 1.6 2 3.4 2.4-1a7 7 0 002 1.2L10 21h4l.5-2.6a7 7 0 002-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z",
  about: "M12 22a10 10 0 100-20 10 10 0 000 20zM12 16v-4M12 8h.01",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 018 0v4",
  shield: "M12 2l8 4v6c0 5-3.5 9-8 10-4.5-1-8-5-8-10V6zM9 12l2 2 4-4",
  stop: "M12 22a10 10 0 100-20 10 10 0 000 20zM9 9h6v6H9z",
  check: "M20 6L9 17l-5-5",
  phone: "M8 3h8a2 2 0 012 2v14a2 2 0 01-2 2H8a2 2 0 01-2-2V5a2 2 0 012-2zM11 18h2",
  sparkles: "M12 3l1.8 4.7L18 9.5l-4.2 1.8L12 16l-1.8-4.7L6 9.5l4.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z",
  chat: "M4 5h16v11H8l-4 4zM8 9h8M8 12h5",
  laptop: "M4 6h16v10H4zM2 19h20",
  server: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01",
  close: "M18 6L6 18M6 6l12 12",
};
const svg = (d, cls = "h-5 w-5") =>
  `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;

const toggle = (name, on, disabled = false) =>
  `<button class="switch" role="switch" aria-checked="${!!on}" data-toggle="${name}" ${disabled ? "disabled" : ""}><span class="sr-only">${name}</span></button>`;

function statusOf(s) {
  if (s.relay !== "online") return { pill: "pill-off", text: "Connecting…", dot: "bg-mist pulse" };
  if (!s.enabled) return { pill: "pill-off", text: "Remote control is off", dot: "bg-mist" };
  if (s.job) return { pill: "pill-busy", text: "Working", dot: "bg-amber pulse" };
  return { pill: "pill-online", text: "Ready for your phone", dot: "bg-mint" };
}

// ---------- AI chooser (setup and dashboard) ----------

function aiReady() {
  if (!draft) return false;
  if (draft.provider === "chatgpt") return state.ai.chatgpt.signedIn;
  return aiTest?.ok === true;
}

// The ChatGPT models this account offers, loaded once when the panel shows.
async function loadChatGPTModels() {
  if (busy.models) return;
  busy.models = true;
  try {
    models.chatgpt = await api.chatgptModels();
  } catch {
    models.chatgpt = [];
  } finally {
    busy.models = false;
    render();
  }
}

function aiPanel() {
  const a = state.ai;
  draft ??= { provider: a.provider, model: a.model, customUrl: a.customUrl, customKey: "" };
  // Like a hero card: the recommended choice is large on the left, the others
  // stacked on the right. The chosen one turns bright (.choice[aria-pressed]).
  const card = (id, title, text, badge, ico, big) => `
    <button class="choice ${big ? "min-h-[13.5rem] justify-between md:row-span-2" : ""}" aria-pressed="${draft.provider === id}" data-action="pick-ai" data-id="${id}">
      <span class="flex w-full items-start justify-between gap-3"><span class="grid h-10 w-10 place-items-center rounded-xl bg-white/10 ring-1 ring-white/15">${svg(icon[ico])}</span>${badge || ""}</span>
      <span class="mt-3 block"><span class="block ${big ? "text-2xl font-bold tracking-tight" : "font-semibold"}">${title}</span>
      <span class="mt-1 block text-sm text-mist">${text}</span></span>
    </button>`;
  let detail = "";
  if (draft.provider === "chatgpt") {
    const c = a.chatgpt;
    if (a.download)
      detail = `<p class="text-sm text-mist">Downloading OpenAI's ChatGPT connector… ${Math.round(a.download.progress * 100)}%</p>
        <div class="mt-3 h-2 overflow-hidden rounded-full bg-white/10"><div class="h-full w-0 rounded-full bg-gradient-to-r from-violet to-indigo transition-all" data-progress="${a.download.progress}"></div></div>`;
    else if (c.signedIn) {
      if (models.chatgpt === null && !busy.models) queueMicrotask(loadChatGPTModels);
      const chosen = state.ai.provider === "chatgpt" ? state.ai.model || "" : "";
      const pill = (id, label) =>
        `<button class="pill ${chosen === id ? "bg-violet/20 text-white ring-violet" : "bg-white/5 text-mist ring-white/10"}" data-action="chatgpt-model" data-model="${esc(id)}">${esc(label)}</button>`;
      detail = `<p class="flex items-center gap-2 text-mint"><span class="dot bg-mint"></span>Signed in to ChatGPT. Requests count toward your plan.</p>
        <div class="mt-5 border-t border-line pt-4"><span class="label">Model</span>
          ${
            models.chatgpt === null
              ? `<p class="text-sm text-mist">Loading the models your plan includes…</p>`
              : `<div class="flex flex-wrap gap-2">${pill("", "Automatic")}${models.chatgpt.map((m) => pill(m.id, m.name)).join("")}</div>
                 <p class="mt-2 text-xs text-mist">Automatic uses OpenAI's recommended model. Only models that can see your screen are listed. The change applies to your next request.</p>`
          }</div>`;
    } else
      detail = `<p class="text-sm text-mist">${c.installed ? "Sign in with your ChatGPT account. Your browser opens OpenAI's sign-in page." : "TellPC downloads OpenAI's official ChatGPT connector once (about 170 MB), then opens OpenAI's sign-in page in your browser."}</p>
        <button class="btn-primary mt-4" data-action="chatgpt" ${busy.chatgpt ? "disabled" : ""}>${busy.chatgpt ? "Waiting for sign-in…" : c.installed ? "Sign in with ChatGPT" : "Set up ChatGPT"}</button>`;
  } else if (draft.provider === "ollama") {
    const list = models.ollama;
    detail = `<p class="text-sm text-mist">Runs on this PC with <b class="text-white">Ollama</b>. Free, and nothing leaves your computer. Slower and less capable than ChatGPT; best for simple tasks.</p>
      <div class="mt-4 flex flex-wrap items-center gap-2">
        <button class="btn-ghost" data-action="ollama-models" ${busy.models ? "disabled" : ""}>${busy.models ? "Looking…" : "Find my models"}</button>
        <button class="btn-ghost" data-action="link" data-link="ollama">Get Ollama ↗</button>
      </div>
      ${
        list === null
          ? ""
          : list.length
            ? `<div class="mt-4 flex flex-wrap gap-2">${list
                .map((m) => `<button class="pill ${draft.model === m ? "bg-violet/20 text-white ring-violet" : "bg-white/5 text-mist ring-white/10"}" data-action="pick-model" data-model="${esc(m)}">${esc(m)}</button>`)
                .join("")}</div><p class="mt-2 text-xs text-mist">Pick a vision model, such as qwen3-vl:2b-instruct.</p>`
            : `<p class="mt-3 text-sm text-amber">No models yet. In a terminal, run <code class="rounded bg-white/10 px-1.5">ollama pull qwen3-vl:2b-instruct</code>.</p>`
      }`;
  } else {
    detail = `<p class="text-sm text-mist">Any server that speaks the OpenAI API, such as LM Studio or vLLM.</p>
      <div class="mt-4 grid gap-3 sm:grid-cols-2">
        <label class="sm:col-span-2"><span class="label">Server address</span><input class="field" data-field="customUrl" placeholder="http://localhost:1234/v1" value="${esc(draft.customUrl)}" /></label>
        <label><span class="label">Key (optional, stored encrypted)</span><input class="field" type="password" data-field="customKey" placeholder="••••••" value="${esc(draft.customKey)}" /></label>
        <label><span class="label">Model</span><input class="field" data-field="model" list="custom-models" placeholder="model name" value="${esc(draft.model)}" />
          <datalist id="custom-models">${(models.custom || []).map((m) => `<option value="${esc(m)}">`).join("")}</datalist></label>
      </div>
      <button class="btn-ghost mt-3" data-action="custom-models" ${busy.models ? "disabled" : ""}>${busy.models ? "Loading…" : "Load models from server"}</button>`;
  }
  const testable = draft.provider !== "chatgpt";
  return `
    <div class="grid gap-3 md:grid-cols-[1.15fr_1fr]">
      ${card("chatgpt", "Use ChatGPT", "Sign in with the plan you have. Best for multi-step tasks; requests count toward your plan.", `<span class="pill bg-white/15 text-white ring-white/25">Best for most people</span>`, "chat", true)}
      ${card("ollama", "Keep it on this PC", "Local models with Ollama. Free and private, but slower.", "", "laptop")}
      ${card("custom", "Connect your own server", "LM Studio, vLLM or any OpenAI-compatible server.", "", "server")}
    </div>
    <div class="card mt-4 p-5">${detail}
      ${testable ? `<div class="mt-5 flex items-center gap-3 border-t border-line pt-4">
        <button class="btn-primary" data-action="test-ai" ${busy.test ? "disabled" : ""}>${busy.test ? "Testing…" : "Save and test"}</button>
        ${aiTest ? `<span class="text-sm ${aiTest.ok ? "text-mint" : "text-amber"}">${aiTest.ok ? svg(icon.check, "inline h-4 w-4 -mt-0.5 mr-1") : ""}${esc(aiTest.message)}</span>` : ""}
      </div>` : ""}
    </div>`;
}

// ---------- pairing (setup and dashboard) ----------

function pairPanel() {
  const p = state.pairing;
  const done = state.phones.length > pairedFrom;
  if (done && !p) {
    const phone = state.phones.at(-1);
    return `<div class="card fade-in flex flex-col items-center p-10 text-center">
      <div class="grid h-16 w-16 place-items-center rounded-2xl bg-mint/15 text-mint ring-1 ring-mint/30">${svg(icon.check, "h-8 w-8")}</div>
      <h3 class="mt-5 text-2xl font-semibold">${esc(phone?.name || "Your phone")} is paired</h3>
      <p class="mt-2 max-w-sm text-mist">Send your first request from the phone, for example “show me my screen”.</p>
    </div>`;
  }
  if (p?.request)
    return `<div class="card fade-in flex flex-col items-center p-10 text-center ring-amber/50">
      <div class="grid h-16 w-16 place-items-center rounded-2xl bg-amber/15 text-amber ring-1 ring-amber/40">${svg(icon.phone, "h-8 w-8")}</div>
      <h3 class="mt-5 text-2xl font-semibold">Allow “${esc(p.request.name)}” to control this PC?</h3>
      <p class="mt-2 max-w-md text-mist">It will be able to send requests, see the screen and approve actions. You can remove it any time under Devices.</p>
      <p class="mt-1 text-xs text-mist">Device ${esc(p.request.id)}</p>
      <div class="mt-7 flex gap-3">
        <button class="btn-ghost min-w-28" data-action="pair-deny">Deny</button>
        <button class="btn-primary min-w-28" data-action="pair-allow">Allow</button>
      </div>
    </div>`;
  if (!p)
    return `<div class="card flex flex-col items-center p-10 text-center">
      <p class="text-mist">${state.relay === "online" ? "Creating a pairing code…" : "Waiting for an internet connection…"}</p>
    </div>`;
  const left = Math.max(0, Math.round((p.expires - Date.now()) / 60000));
  return `<div class="grid items-center gap-8 md:grid-cols-[auto_1fr]">
    <div class="rounded-3xl bg-white p-4 shadow-[0_30px_80px_-30px_rgb(124_108_255/0.8)]">
      <img src="${p.qr}" width="260" height="260" alt="Pairing QR code" class="block" />
    </div>
    <div>
      <ol class="space-y-4">
        ${[
          ["Open your phone's camera", "Point it at the code. No app to install."],
          ["Tap the link that appears", "The TellPC phone app opens in your browser."],
          ["Name your phone and tap Pair", "Then confirm here on this PC."],
        ]
          .map(
            ([t, d], i) => `<li class="flex gap-3"><span class="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-violet/15 text-sm font-semibold text-violet ring-1 ring-violet/30">${i + 1}</span>
            <div><div class="font-semibold">${t}</div><div class="text-sm text-mist">${d}</div></div></li>`,
          )
          .join("")}
      </ol>
      <p class="mt-6 flex items-center gap-2 text-sm text-mist"><span class="dot bg-violet pulse"></span>Waiting for your phone… The code works once, for ${left} more min.</p>
      <details class="mt-4 text-xs text-mist"><summary class="cursor-pointer">Testing on this PC?</summary>
        <p class="mt-2 select-text break-all rounded-lg bg-white/5 p-2">${esc(p.link)}</p></details>
    </div>
  </div>`;
}

// ---------- setup ----------

function setup() {
  const steps = ["welcome", "ai", "pair", "done"];
  const at = steps.indexOf(view) < 0 ? 0 : steps.indexOf(view);
  const bar = `<div class="mb-10 flex items-center gap-2">${steps
    .map((s, i) => `<span class="h-1.5 flex-1 rounded-full ${i <= at ? "bg-gradient-to-r from-violet to-indigo" : "bg-white/10"}"></span>`)
    .join("")}</div>`;
  let body = "";
  if (steps[at] === "welcome")
    body = `<div class="fade-in text-center">
      <img src="../assets/icon.svg" width="84" height="84" alt="" class="mx-auto rounded-3xl shadow-[0_20px_60px_-15px_rgb(124_108_255/0.9)]" />
      <h1 class="mt-8 text-6xl font-bold tracking-[-0.035em]">Welcome to <span class="text-gradient">TellPC</span></h1>
      <p class="mx-auto mt-4 max-w-lg text-lg text-mist">Tell this PC what to do from your phone, from anywhere. An AI agent does the work, and asks you before anything important.</p>
      <div class="mx-auto mt-11 grid max-w-3xl gap-4 text-left sm:grid-cols-3">
        ${[
          ["lock", "Encrypted", "Your phone and PC share a key nobody else has."],
          ["shield", "Asks first", "Sending, paying or deleting waits for your Allow."],
          ["stop", "Always stoppable", "Stop from the phone, or just move the mouse."],
        ]
          .map(([i, t, d]) => `<div class="card p-4"><div class="grid h-10 w-10 place-items-center rounded-xl bg-violet/15 text-violet ring-1 ring-violet/30">${svg(icon[i])}</div><div class="mt-2 font-semibold">${t}</div><div class="text-sm text-mist">${d}</div></div>`)
          .join("")}
      </div>
      <button class="btn-primary mt-10 px-8 py-3 text-base" data-action="go" data-view="ai">Get started</button>
    </div>`;
  else if (steps[at] === "ai")
    body = `<div class="fade-in"><p class="kicker">Step 1 of 2</p><h2 class="mt-2 text-5xl font-bold tracking-[-0.03em]">Choose your AI</h2>
      <p class="mt-3 text-lg text-mist">It reads your screen and works out the steps. You can switch any time.</p><div class="mt-8">${aiPanel()}</div>
      <div class="mt-8 flex justify-between"><button class="btn-ghost" data-action="go" data-view="welcome">Back</button>
      <button class="btn-primary px-6" data-action="go" data-view="pair" ${aiReady() ? "" : "disabled"}>Continue</button></div></div>`;
  else if (steps[at] === "pair")
    body = `<div class="fade-in"><p class="kicker">Step 2 of 2</p><h2 class="mt-2 text-5xl font-bold tracking-[-0.03em]">Pair your phone</h2>
      <p class="mt-3 text-lg text-mist">Scan the code with the phone you'll use to control this PC.</p><div class="mt-8">${pairPanel()}</div>
      <div class="mt-8 flex justify-between"><button class="btn-ghost" data-action="go" data-view="ai">Back</button>
      <div class="flex gap-2"><button class="btn-ghost" data-action="go" data-view="done">Skip for now</button>
      <button class="btn-primary px-6" data-action="go" data-view="done" ${state.phones.length > pairedFrom ? "" : "disabled"}>Continue</button></div></div></div>`;
  else
    body = `<div class="fade-in text-center"><div class="mx-auto grid h-20 w-20 place-items-center rounded-3xl bg-mint/15 text-mint ring-1 ring-mint/30">${svg(icon.check, "h-10 w-10")}</div>
      <h2 class="mt-7 text-5xl font-bold tracking-[-0.03em]">You're all set</h2>
      <p class="mx-auto mt-3 max-w-md text-mist">TellPC keeps running in the tray, near the clock. Keep this PC on and unlocked while you're away.</p>
      <button class="btn-primary mt-9 px-8 py-3 text-base" data-action="finish">Open TellPC</button></div>`;
  return `<div class="h-full overflow-y-auto p-5"><div class="setup-panel mx-auto max-w-5xl rounded-[2rem] px-12 py-11">${bar}${body}</div></div>`;
}

// ---------- dashboard ----------

const NAV = [
  ["overview", "Overview"],
  ["devices", "Devices"],
  ["activity", "Activity"],
  ["ai", "AI model"],
  ["settings", "Settings"],
  ["about", "About"],
];

function dashboard() {
  const st = statusOf(state);
  const nav = NAV.map(
    ([id, label]) =>
      `<button class="nav-item" data-action="nav" data-view="${id}" ${view === id ? 'aria-current="page"' : ""}>${svg(icon[id])}${label}${
        id === "devices" ? `<span class="ml-auto text-xs text-mist">${state.phones.length}</span>` : ""
      }</button>`,
  ).join("");
  return `<div class="flex h-full">
    <aside class="side m-3 mr-0 flex w-60 shrink-0 flex-col rounded-3xl px-3 py-4">
      <div class="mb-6 flex items-center gap-2.5 px-3 text-lg font-semibold"><img src="../assets/icon.svg" width="26" height="26" alt="" class="rounded-lg" /><span>Tell<span class="text-violet">PC</span></span></div>
      <nav class="space-y-1">${nav}</nav>
      <div class="mt-auto px-3"><span class="${st.pill}"><span class="dot ${st.dot}"></span>${st.text}</span></div>
    </aside>
    <main class="min-w-0 flex-1 overflow-y-auto"><div class="mx-auto max-w-4xl px-8 py-8 fade-in">${page()}</div></main>
  </div>
  ${modal === "pair" ? pairModal() : ""}`;
}

function header(title, sub, actions = "") {
  return `<div class="mb-7 flex items-end justify-between gap-4"><div><h1 class="text-4xl font-bold tracking-[-0.03em]">${title}</h1>${
    sub ? `<p class="mt-1 text-mist">${sub}</p>` : ""
  }</div><div class="flex gap-2">${actions}</div></div>`;
}

function page() {
  const s = state;
  if (view === "devices") {
    const rows = s.phones.length
      ? s.phones
          .map((p) => {
            const name =
              renaming === p.id
                ? `<input class="field max-w-xs py-1.5" data-rename="${esc(p.id)}" value="${esc(p.name)}" autofocus />`
                : `<div class="font-semibold">${esc(p.name)}</div>`;
            const actions =
              confirmRemove === p.id
                ? `<span class="text-sm text-mist">Remove this phone?</span><button class="btn-ghost py-1.5" data-action="remove-cancel">Keep</button><button class="btn-danger py-1.5" data-action="remove-yes" data-id="${esc(p.id)}">Remove</button>`
                : `<button class="btn-ghost py-1.5" data-action="${renaming === p.id ? "rename-save" : "rename"}" data-id="${esc(p.id)}">${renaming === p.id ? "Save" : "Rename"}</button><button class="btn-ghost py-1.5 text-[#ffb4b6]" data-action="remove" data-id="${esc(p.id)}">Remove</button>`;
            return `<div class="card flex items-center gap-4 p-4"><div class="grid h-11 w-11 place-items-center rounded-xl bg-violet/15 text-violet ring-1 ring-violet/30">${svg(icon.phone)}</div>
              <div class="min-w-0 flex-1">${name}<div class="text-sm text-mist">Added ${ago(p.added)} · last active ${ago(p.lastSeen)}</div></div>
              <div class="flex items-center gap-2">${actions}</div></div>`;
          })
          .join("")
      : `<div class="card flex flex-col items-center p-12 text-center"><div class="grid h-14 w-14 place-items-center rounded-2xl bg-violet/15 text-violet ring-1 ring-violet/30">${svg(icon.phone, "h-7 w-7")}</div><p class="mt-3 font-semibold">No phones yet</p><p class="text-mist">Pair the phone you'll use to control this PC.</p></div>`;
    return header("Devices", "Phones that can control this PC.", `<button class="btn-primary" data-action="pair">Pair a phone</button>`) + `<div class="space-y-3">${rows}</div>`;
  }
  if (view === "activity") {
    const label = {
      request: "Request", result: "Result", approval: "Asked to allow", allowed: "Allowed", refused: "Refused",
      paired: "Paired", "pair-denied": "Pairing denied", removed: "Removed", stop: "Stopped", screenshot: "Viewed the screen",
      enabled: "Remote control on", disabled: "Remote control off", ai: "AI changed", approvals: "Approval setting changed",
    };
    const rows = activity.length
      ? activity
          .map((e) => {
            const text = e.text || (e.steps ? e.steps.join(", ") : e.provider ? e.provider + (e.model ? " · " + e.model : "") : e.mode || "");
            const tone = e.event === "result" ? (e.ok ? "bg-mint" : "bg-rose") : e.event === "refused" ? "bg-rose" : e.event === "approval" ? "bg-amber" : "bg-violet";
            return `<li class="flex gap-4 py-3"><span class="mt-2 dot ${tone}"></span><div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-baseline gap-x-2"><span class="font-medium">${label[e.event] || esc(e.event)}</span>${e.phone ? `<span class="text-sm text-mist">· ${esc(e.phone)}</span>` : ""}<span class="ml-auto text-xs text-mist">${new Date(e.at).toLocaleString()}</span></div>
              ${text ? `<p class="mt-0.5 break-words text-sm text-mist">${esc(text).slice(0, 400)}</p>` : ""}</div></li>`;
          })
          .join("")
      : `<li class="py-10 text-center text-mist">Nothing yet. Requests from your phones show up here.</li>`;
    return header("Activity", "Everything your phones asked this PC to do.", `<button class="btn-ghost" data-action="refresh-activity">Refresh</button><button class="btn-ghost" data-action="open-folder">Open log folder</button>`) +
      `<ul class="card divide-y divide-line px-5">${rows}</ul>`;
  }
  if (view === "ai")
    return header("AI model", `The engine behind your agent. You can switch any time. Now using <span class="text-white">${esc(s.ai.label)}${s.ai.model ? " · " + esc(s.ai.model) : ""}</span>.`) + aiPanel();
  if (view === "settings") {
    const row = (title, text, control) => `<div class="flex items-center justify-between gap-6 py-4"><div><div class="font-medium">${title}</div><div class="text-sm text-mist">${text}</div></div>${control}</div>`;
    const modes = Object.entries(s.approvalModes)
      .map(([id, label]) => `<button class="choice" aria-pressed="${s.approvals === id}" data-action="approvals" data-id="${id}"><span class="font-semibold">${label}</span><span class="text-sm text-mist">${
        id === "matters" ? "Ask before sending, paying, deleting or running something. Recommended." : "Ask before every click and keystroke. Slower."
      }</span></button>`)
      .join("");
    return header("Settings") +
      `<div class="card divide-y divide-line px-5">
        ${row("Allow remote control", "Turn off to block every request from your phones.", toggle("enabled", s.enabled))}
        ${s.windows === false ? "" : `
        ${row("Start with Windows", s.canStartAtLogin ? "TellPC starts quietly in the tray when you sign in." : "Available in the installed app.", toggle("startAtLogin", s.startAtLogin, !s.canStartAtLogin))}
        ${row("TellPC pointer", "Show TellPC's animated pointer instead of the normal one while a request runs.", toggle("showPointer", s.showPointer))}
        ${row("Automatic updates", "Download new versions in the background and install on restart.", toggle("autoUpdate", s.autoUpdate))}`}
      </div>
      <h2 class="mt-8 mb-3 font-semibold">Ask the phone before</h2><div class="grid gap-3 md:grid-cols-2">${modes}</div>
      <h2 class="mt-8 mb-3 font-semibold">Advanced</h2>
      <div class="card divide-y divide-line px-5">${row("Relay", esc(s.relayUrl), `<span class="${s.relay === "online" ? "pill-online" : "pill-off"}">${s.relay === "online" ? "Connected" : "Offline"}</span>`)}
      ${row("Data folder", "Settings, keys (encrypted) and the activity log.", `<button class="btn-ghost" data-action="open-folder">Open</button>`)}</div>`;
  }
  if (view === "about")
    return header("About") +
      `<div class="card flex items-center gap-5 p-6"><img src="../assets/icon.svg" width="56" height="56" alt="" class="rounded-2xl" />
        <div><div class="text-xl font-semibold">TellPC ${esc(s.version)}</div><div class="text-mist">Built on Opensky ${esc(s.opensky || "")} · MIT licensed</div></div></div>
      <div class="mt-4 flex gap-2"><button class="btn-ghost" data-action="link" data-link="github">TellPC on GitHub ↗</button><button class="btn-ghost" data-action="link" data-link="opensky">Opensky ↗</button></div>
      <p class="mt-6 text-sm text-mist">TellPC is an independent open-source project built on Opensky by Saad Kamal and contributors. It isn't affiliated with Opensky or OpenAI.</p>`;

  // Overview
  const st = statusOf(s);
  const job = s.job
    ? `<div class="card mt-5 flex items-center gap-4 p-5 ring-amber/50"><span class="dot bg-amber pulse"></span><div class="min-w-0 flex-1"><div class="font-semibold">Working for ${esc(s.job.phone)}</div>
       <div class="truncate text-sm text-mist">“${esc(s.job.text)}” · ${esc(s.job.status)}</div></div><button class="btn-danger" data-action="stop">Stop</button></div>`
    : "";
  const upd =
    s.update?.status === "ready"
      ? `<div class="card mt-5 flex items-center gap-4 p-5 ring-violet/50"><span class="text-violet">${svg(icon.sparkles, "h-6 w-6")}</span><div class="flex-1"><div class="font-semibold">TellPC ${esc(s.update.version)} is ready</div><div class="text-sm text-mist">Restart to finish updating.</div></div><button class="btn-primary" data-action="install-update">Restart now</button></div>`
      : "";
  const tile = (title, value, action, label) => `<div class="card flex flex-col p-5"><div class="text-sm text-mist">${title}</div><div class="mt-1 text-lg font-semibold">${value}</div>
    <button class="mt-auto self-start pt-4 text-sm text-violet hover:underline" data-action="nav" data-view="${action}">${label} →</button></div>`;
  return `<div class="hero-panel relative overflow-hidden rounded-3xl p-8">
      <div class="flex items-start justify-between gap-6"><div>
        <span class="${st.pill}"><span class="dot ${st.dot}"></span>${st.text}</span>
        <h1 class="mt-4 text-5xl font-bold tracking-[-0.03em]">${esc(s.pc)}</h1>
        <p class="mt-2 max-w-md text-mist">${s.phones.length ? `${s.phones.length} phone${s.phones.length > 1 ? "s" : ""} can send requests to this PC.` : "Pair a phone to start sending requests."}</p>
      </div><div class="flex flex-col items-end gap-2"><div class="flex items-center gap-3 text-sm text-mist">Remote control ${toggle("enabled", s.enabled)}</div></div></div>
      <div class="mt-6 flex gap-2"><button class="btn-primary" data-action="pair">Pair a phone</button><button class="btn-ghost" data-action="nav" data-view="activity">View activity</button></div>
    </div>
    ${job}${upd}
    <div class="mt-5 grid gap-4 md:grid-cols-3">
      ${tile("Paired phones", s.phones.length, "devices", "Manage")}
      ${tile("AI model", esc(s.ai.label), "ai", "Change")}
      ${tile("Ask the phone before", esc(s.approvalModes[s.approvals] || ""), "settings", "Settings")}
    </div>`;
}

function pairModal() {
  return `<div class="fixed inset-0 z-40 grid place-items-center bg-black/70 p-6 backdrop-blur-sm">
    <div class="glass-strong w-full max-w-3xl rounded-3xl p-8 fade-in">
      <div class="mb-6 flex items-start justify-between"><div><h2 class="text-2xl font-semibold">Pair a phone</h2><p class="text-mist">Scan the code with the phone you want to add.</p></div>
      <button class="btn-ghost px-3" data-action="close-modal" aria-label="Close">${svg(icon.close)}</button></div>${pairPanel()}
      ${state.phones.length > pairedFrom && !state.pairing ? `<div class="mt-6 text-right"><button class="btn-primary" data-action="close-modal">Done</button></div>` : ""}
    </div></div>`;
}

// ---------- rendering and actions ----------

let lastHtml = "";
let lastScreen = "";
function render() {
  if (!state) return;
  const html = state.setupDone ? dashboard() : setup();
  // Nothing visible changed: leave the page alone, so it doesn't flicker.
  if (html === lastHtml) return;
  lastHtml = html;
  const screen = `${state.setupDone}:${view}:${modal}`;
  if (screen !== lastScreen) {
    lastScreen = screen;
    root.classList.add("enter");
    setTimeout(() => root.classList.remove("enter"), 400);
  }
  const focused = document.activeElement?.dataset?.field || document.activeElement?.dataset?.rename;
  root.innerHTML = html;
  // The page's CSP blocks style attributes, so widths are set here instead.
  for (const bar of root.querySelectorAll("[data-progress]")) bar.style.width = Number(bar.dataset.progress) * 100 + "%";
  if (focused) {
    const el = root.querySelector(`[data-field="${focused}"], [data-rename="${focused}"]`);
    el?.focus();
    el?.setSelectionRange?.(el.value.length, el.value.length);
  }
}

function enterPairing() {
  pairedFrom = state.phones.length;
  if (!state.pairing) run("pair", () => api.startPairing());
}

async function go(next) {
  if (next === "pair") enterPairing();
  if (view === "pair" && next !== "pair" && state.pairing && !state.pairing.request) api.cancelPairing();
  view = next;
  if (next === "activity") activity = await api.activity();
  render();
}

async function saveAI() {
  await api.chooseAI({ ...draft, customKey: draft.provider === "custom" ? draft.customKey : undefined });
  aiTest = await api.testAI();
}

root.addEventListener("click", async (e) => {
  const t = e.target.closest("[data-action], [data-toggle]");
  if (!t) return;
  if (t.dataset.toggle) return run("toggle", () => api.setSetting(t.dataset.toggle, t.getAttribute("aria-checked") !== "true"));
  const { action, id } = t.dataset;
  switch (action) {
    case "go":
    case "nav":
      return go(t.dataset.view);
    case "finish":
      await api.finishSetup();
      view = "overview";
      return render();
    case "pick-ai":
      draft = { ...draft, provider: id, model: id === state.ai.provider ? state.ai.model : "" };
      aiTest = null;
      if (id === "chatgpt" && state.ai.chatgpt.signedIn) api.chooseAI({ provider: "chatgpt" });
      return render();
    case "pick-model":
      draft.model = t.dataset.model;
      aiTest = null;
      return render();
    case "chatgpt":
      return run("chatgpt", async () => {
        if (!state.ai.chatgpt.installed) await api.installChatGPT();
        await api.signInChatGPT();
        await api.chooseAI({ provider: "chatgpt" });
        toast("Signed in to ChatGPT.", "info");
      });
    case "chatgpt-model":
      return run("models", async () => {
        await api.chooseAI({ provider: "chatgpt", model: t.dataset.model });
        toast(t.dataset.model ? `ChatGPT will use ${t.textContent.trim()}.` : "ChatGPT will pick the model automatically.", "info");
      });
    case "ollama-models":
      return run("models", async () => {
        models.ollama = await api.ollamaModels().catch((err) => {
          models.ollama = null;
          throw Error("Ollama isn't running. Start it, or get it from ollama.com.");
        });
        if (!draft.model && models.ollama.length) draft.model = models.ollama.find((m) => /vl|vision|llava/i.test(m)) || models.ollama[0];
      });
    case "custom-models":
      return run("models", async () => (models.custom = await api.customModels(draft.customUrl, draft.customKey || undefined)));
    case "test-ai":
      return run("test", saveAI);
    case "link":
      return api.open(t.dataset.link);
    case "pair":
      modal = "pair";
      enterPairing();
      return render();
    case "close-modal":
      modal = null;
      if (state.pairing && !state.pairing.request) api.cancelPairing();
      return render();
    case "pair-allow":
    case "pair-deny":
      return api.decidePairing(action === "pair-allow");
    case "rename":
      renaming = id;
      return render();
    case "rename-save": {
      const input = root.querySelector(`[data-rename="${CSS.escape(id)}"]`);
      renaming = null;
      return run("rename", () => api.renamePhone(id, input?.value || ""));
    }
    case "remove":
      confirmRemove = id;
      return render();
    case "remove-cancel":
      confirmRemove = null;
      return render();
    case "remove-yes":
      confirmRemove = null;
      return run("remove", () => api.removePhone(id));
    case "stop":
      return api.stop();
    case "approvals":
      return run("settings", () => api.setSetting("approvals", id));
    case "open-folder":
      return api.openLogFolder();
    case "refresh-activity":
      activity = await api.activity();
      return render();
    case "install-update":
      return api.installUpdate();
  }
});

root.addEventListener("input", (e) => {
  const f = e.target.dataset.field;
  if (f && draft) {
    draft[f] = e.target.value;
    aiTest = null;
  }
});
root.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.dataset.rename) root.querySelector(`[data-action="rename-save"][data-id="${CSS.escape(e.target.dataset.rename)}"]`)?.click();
});

api.onState((s) => {
  const firstPhone = state && s.phones.length > state.phones.length;
  state = s;
  if (firstPhone && modal !== "pair" && view !== "pair") toast(`${s.phones.at(-1).name} is paired.`, "info");
  // Don't redraw under the cursor while someone types.
  if (document.activeElement?.matches("input")) return;
  render();
});
api.onView((v) => {
  if (v === "pair") {
    if (state.setupDone) {
      modal = "pair";
      if (!state.pairing) enterPairing();
    } else {
      if (view !== "pair") pairedFrom = state.phones.length;
      view = "pair";
    }
  } else view = v;
  render();
});

setInterval(() => state?.pairing && !document.activeElement?.matches("input") && render(), 30_000);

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

(async () => {
  try {
    state = await api.state();
    view = state.setupDone ? "overview" : "welcome";
    render();
  } finally {
    hideSplash();
  }
})();
