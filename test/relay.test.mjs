import test from "node:test";
import assert from "node:assert/strict";
import { createRelay } from "../relay/server.mjs";
import { createIdentity, identityId } from "../shared/crypto.mjs";
import { RelayClient } from "../shared/relay-client.mjs";

const quiet = () => {};

function connect(port, identity, handlers = {}) {
  return new Promise((resolve) => {
    const client = new RelayClient(`ws://127.0.0.1:${port}/relay`, identity, {
      ...handlers,
      onState: (s) => s === "online" && resolve(client),
    });
    client.start();
  });
}

function next(fn) {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, handler: (...args) => resolve(fn ? fn(...args) : args) };
}

test("signed-in devices can message each other; offline peers are reported", async (t) => {
  const relay = await createRelay({ port: 0, log: quiet });
  t.after(() => relay.close());
  const phoneId = await createIdentity();
  const pcId = await createIdentity();
  const got = next((from, body) => ({ from, body }));
  const offline = next((to) => to);
  const phone = await connect(relay.port, phoneId, { onOffline: offline.handler });
  const pc = await connect(relay.port, pcId, { onMessage: got.handler });
  t.after(() => {
    phone.stop();
    pc.stop();
  });

  assert.ok(phone.send(pc.id, { kind: "msg", x: "sealed" }));
  assert.deepEqual(await got.promise, { from: phone.id, body: { kind: "msg", x: "sealed" } });

  phone.send("AAAAAAAAAAAAAAAAAAAAAA", { kind: "msg", x: "y" });
  assert.equal(await offline.promise, "AAAAAAAAAAAAAAAAAAAAAA");
});

test("the relay closes a connection whose signature is wrong", async (t) => {
  const relay = await createRelay({ port: 0, log: quiet });
  t.after(() => relay.close());
  const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/relay`);
  const closed = new Promise((resolve) => (ws.onclose = (e) => resolve(e.code)));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.op === "challenge") ws.send(JSON.stringify({ op: "auth", pub: "AAAA", sig: "AAAA" }));
  };
  assert.equal(await closed, 4005);
  assert.equal(relay.clients.size, 0);
});

test("messages before sign-in are refused", async (t) => {
  const relay = await createRelay({ port: 0, log: quiet });
  t.after(() => relay.close());
  const ws = new WebSocket(`ws://127.0.0.1:${relay.port}/relay`);
  const closed = new Promise((resolve) => (ws.onclose = (e) => resolve(e.code)));
  ws.onopen = () => ws.send(JSON.stringify({ op: "send", to: "x", body: {} }));
  assert.equal(await closed, 4004);
});

test("a device that signs in twice keeps the newer connection, and the older one stays off", async (t) => {
  const relay = await createRelay({ port: 0, log: quiet });
  t.after(() => relay.close());
  const identity = await createIdentity();
  const states = [];
  const first = await connect(relay.port, identity, { onState: (s) => states.push(s) });
  first.handlers.onState = (s) => states.push(s);
  const second = await connect(relay.port, identity);
  t.after(() => {
    first.stop();
    second.stop();
  });
  await new Promise((r) => setTimeout(r, 1500));
  // Without the fix the two would take turns, reconnecting every second.
  assert.deepEqual(states, ["replaced"]);
  assert.equal(first.replaced, true);
  assert.equal(relay.clients.get(second.id).readyState, 1);
});

test("presence reports who is online", async (t) => {
  const relay = await createRelay({ port: 0, log: quiet });
  t.after(() => relay.close());
  const pcIdentity = await createIdentity();
  const pcId = await identityId(pcIdentity);
  const answer = next((online) => online);
  const phone = await connect(relay.port, await createIdentity(), { onPresence: answer.handler });
  const pc = await connect(relay.port, pcIdentity);
  t.after(() => {
    phone.stop();
    pc.stop();
  });
  phone.presence([pcId, "BBBBBBBBBBBBBBBBBBBBBB"]);
  assert.deepEqual(await answer.promise, { [pcId]: true, BBBBBBBBBBBBBBBBBBBBBB: false });
});

test("the landing page and phone app are served, and paths can't escape their folders", async (t) => {
  const relay = await createRelay({ port: 0, log: quiet });
  t.after(() => relay.close());
  const base = `http://127.0.0.1:${relay.port}`;
  const landing = await fetch(base + "/");
  assert.equal(landing.status, 200);
  assert.match(await landing.text(), /<title>TellPC/);
  assert.match(landing.headers.get("content-security-policy"), /script-src 'self'/);
  const app = await fetch(base + "/app/");
  assert.equal(app.status, 200);
  assert.match(await app.text(), /\/app\/app\.mjs/);
  assert.equal((await fetch(base + "/app", { redirect: "manual" })).status, 301);
  assert.equal((await fetch(base + "/app/app.mjs")).status, 200);
  assert.equal((await fetch(base + "/shared/crypto.mjs")).status, 200);
  assert.equal((await fetch(base + "/app/%2e%2e/package.json")).status, 404);
  assert.equal((await fetch(base + "/%2e%2e/package.json")).status, 404);
  assert.equal((await fetch(base + "/shared/%2e%2e/relay/server.mjs")).status, 404);
});

test("a phone can recover an approval missed while offline", { timeout: 5000 }, async (t) => {
  const { createApprovals } = await import("../bridge/approvals.mjs");
  const relay = await createRelay({ port: 0, log: quiet });
  const phoneIdentity = await createIdentity();
  const id = await identityId(phoneIdentity);
  const offline = next();
  const got = next((from, body) => body);
  const pc = await connect(relay.port, await createIdentity(), {
    onOffline: offline.handler,
    onMessage(from, body) {
      if (body.t === "hello") approvals.restore(from);
      if (body.t === "answer") approvals.answer(from, body.aid, body.allow);
    },
  });
  let phone;
  t.after(() => {
    phone?.stop();
    pc.stop();
    relay.close();
  });
  const approvals = createApprovals(async (to, body) => pc.send(to, body), 4000);
  const card = { t: "approval", aid: "pending", steps: ["Click"] };
  const result = approvals.wait(id, card);
  await offline.promise;
  phone = await connect(relay.port, phoneIdentity, { onMessage: got.handler });
  phone.send(pc.id, { t: "hello" });
  assert.deepEqual(await got.promise, card);
  phone.send(pc.id, { t: "answer", aid: card.aid, allow: false });
  await assert.rejects(result, /Refused/);
});
