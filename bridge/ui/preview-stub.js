// Development only: stands in for preload.cjs so the window can be reviewed
// in a browser. Nothing here ships in the app.
(() => {
  const now = Date.now();
  const qr =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 29 29'><rect width='29' height='29' fill='#fff'/>${Array.from({ length: 300 }, (_, i) => `<rect x='${(i * 7) % 29}' y='${(i * 11) % 29}' width='1' height='1'/>`).join("")}<rect x='1' y='1' width='7' height='7' fill='none' stroke='#000'/><rect x='21' y='1' width='7' height='7' fill='none' stroke='#000'/><rect x='1' y='21' width='7' height='7' fill='none' stroke='#000'/></svg>`,
    );
  let state = {
    version: "0.2.0",
    opensky: "0.9.7",
    pc: "LAPTOP-O71L5U45",
    relay: "online",
    relayUrl: "https://tellpc.shifatdev.workers.dev",
    enabled: true,
    approvals: "matters",
    approvalModes: { matters: "Only when it matters", all: "Every click and keystroke" },
    setupDone: !location.search.includes("setup"),
    autoUpdate: true,
    showPointer: true,
    startAtLogin: true,
    canStartAtLogin: true,
    ai: {
      provider: "chatgpt",
      model: "",
      customUrl: "",
      label: "ChatGPT",
      choices: {},
      chatgpt: { installed: true, signedIn: true },
      download: null,
    },
    job: location.search.includes("job") ? { text: "Find the March invoice and email it to Sam", phone: "Shifat's S23", status: "Thinking…" } : null,
    phones: [
      { id: "a", name: "Shifat's S23", added: new Date(now - 86400000 * 2).toISOString(), lastSeen: new Date(now - 120000).toISOString() },
      { id: "b", name: "iPad", added: new Date(now - 86400000 * 9).toISOString(), lastSeen: new Date(now - 86400000 * 3).toISOString() },
    ],
    pairing: location.search.includes("ask")
      ? { qr, link: "https://tellpc.shifatdev.workers.dev/app/#p=…", expires: now + 540000, request: { name: "Pixel 9", id: "1Esm40xu" } }
      : { qr, link: "https://tellpc.shifatdev.workers.dev/app/#p=…", expires: now + 540000, request: null },
    update: location.search.includes("update") ? { status: "ready", version: "0.2.1" } : { status: "idle" },
  };
  const listeners = [];
  const ok = (v) => Promise.resolve(v);
  window.tellpc = {
    state: () => ok(state),
    open: () => ok(),
    finishSetup: () => ok((state.setupDone = true)),
    chooseAI: () => ok(),
    testAI: () => ok({ ok: true, message: "Ollama is ready (qwen3-vl:2b-instruct)." }),
    ollamaModels: () => ok(["qwen3-vl:2b-instruct", "llama3.2:3b"]),
    customModels: () => ok(["local-model"]),
    installChatGPT: () => ok(),
    signInChatGPT: () => ok(),
    refreshChatGPT: () => ok(),
    startPairing: () => ok(),
    cancelPairing: () => ok(),
    decidePairing: () => ok(),
    removePhone: () => ok(),
    renamePhone: () => ok(),
    stop: () => ok(),
    activity: () =>
      ok([
        { at: new Date(now - 60000).toISOString(), phone: "Shifat's S23", event: "result", ok: true, text: "Done! I emailed Invoice-March.pdf to Sam." },
        { at: new Date(now - 70000).toISOString(), phone: "Shifat's S23", event: "allowed" },
        { at: new Date(now - 80000).toISOString(), phone: "Shifat's S23", event: "approval", steps: ["click Send"] },
        { at: new Date(now - 95000).toISOString(), phone: "Shifat's S23", event: "request", text: "Find the March invoice and email it to Sam" },
        { at: new Date(now - 86400000).toISOString(), phone: "iPad", event: "paired" },
      ]),
    setSetting: () => ok(),
    openLogFolder: () => ok(),
    installUpdate: () => ok(),
    onState: (fn) => listeners.push(fn),
    onView: () => {},
  };
})();
