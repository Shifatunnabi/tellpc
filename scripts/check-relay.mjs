// Checks a running relay from the outside, the way phones and PCs use it.
// Works for the Node relay, `wrangler dev` and the deployed Cloudflare relay.
//   node scripts/check-relay.mjs https://tellpc.<you>.workers.dev
import { createIdentity, identityId } from "../shared/crypto.mjs";
import { RelayClient } from "../shared/relay-client.mjs";

const base = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/+$/, "");
const wsUrl = base.replace(/^http/, "ws") + "/relay";
let failed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    console.log("ok   " + name);
  } catch (e) {
    failed++;
    console.log("FAIL " + name + ": " + e.message);
  }
};
const within = (ms, promise, what) =>
  Promise.race([promise, new Promise((_, no) => setTimeout(() => no(Error(what + " timed out")), ms))]);
const connect = (identity, handlers = {}) =>
  within(
    10000,
    new Promise((resolve) => {
      const c = new RelayClient(wsUrl, identity, { ...handlers, onState: (s) => s === "online" && resolve(c) });
      c.start();
    }),
    "sign-in",
  );

await check("health answers ok", async () => {
  const r = await fetch(base + "/health");
  if ((await r.text()) !== "ok") throw Error("status " + r.status);
});
await check("landing page is served at /", async () => {
  const r = await fetch(base + "/");
  if (!/<title>TellPC/.test(await r.text())) throw Error("status " + r.status);
});
await check("phone app is served at /app/ with security headers", async () => {
  const r = await fetch(base + "/app/");
  const html = await r.text();
  if (!html.includes("/app/app.mjs")) throw Error("no app script in page");
  if (!/script-src 'self'/.test(r.headers.get("content-security-policy") || "")) throw Error("no CSP");
});
await check("shared code is served", async () => {
  const r = await fetch(base + "/shared/crypto.mjs");
  if (!r.ok || !(await r.text()).includes("verifyChallenge")) throw Error("status " + r.status);
});

const phone = await createIdentity();
const pc = await createIdentity();
const pcId = await identityId(pc);
let a, b;
await check("two devices sign in and pass a message", async () => {
  let got;
  const arrived = new Promise((r) => (got = r));
  b = await connect(pc, { onMessage: (from, body) => got({ from, body }) });
  a = await connect(phone);
  a.send(pcId, { kind: "msg", x: "sealed" });
  const m = await within(5000, arrived, "message");
  if (m.from !== a.id || m.body.x !== "sealed") throw Error("wrong message");
});
await check("presence reports the PC online", async () => {
  let got;
  const answered = new Promise((r) => (got = r));
  a.handlers.onPresence = got;
  a.presence([pcId, "AAAAAAAAAAAAAAAAAAAAAA"]);
  const online = await within(5000, answered, "presence");
  if (online[pcId] !== true || online.AAAAAAAAAAAAAAAAAAAAAA !== false) throw Error(JSON.stringify(online));
});
await check("an offline device is reported", async () => {
  let got;
  const answered = new Promise((r) => (got = r));
  a.handlers.onOffline = got;
  a.send("BBBBBBBBBBBBBBBBBBBBBB", { kind: "msg", x: "y" });
  if ((await within(5000, answered, "offline")) !== "BBBBBBBBBBBBBBBBBBBBBB") throw Error("wrong id");
});
await check("a bad signature is refused", async () => {
  const ws = new WebSocket(wsUrl);
  const code = await within(
    10000,
    new Promise((resolve) => {
      ws.onclose = (e) => resolve(e.code);
      ws.onmessage = (e) => {
        if (JSON.parse(e.data).op === "challenge") ws.send(JSON.stringify({ op: "auth", pub: "AAAA", sig: "AAAA" }));
      };
    }),
    "close",
  );
  if (code !== 4005) throw Error("closed with " + code);
});
await check("signing in again replaces the older connection, which stays off", async () => {
  const states = [];
  b.handlers.onState = (s) => states.push(s);
  const again = await connect(pc);
  await new Promise((r) => setTimeout(r, 1500));
  again.stop();
  if (states.join() !== "replaced") throw Error("older connection went: " + states.join());
});

a?.stop();
b?.stop();
console.log(failed ? `${failed} check(s) failed` : "All relay checks passed");
process.exit(failed ? 1 : 0);
