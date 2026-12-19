import test from "node:test";
import assert from "node:assert/strict";
import {
  Channel,
  createIdentity,
  exportIdentity,
  fromB64,
  identityId,
  importIdentity,
  pairKey,
  pairLink,
  rawPublic,
  readPairLink,
  randomToken,
  sameToken,
  seal,
  signChallenge,
  toB64,
  unseal,
  verifyChallenge,
} from "../shared/crypto.mjs";

async function device(extractable = false) {
  const identity = await createIdentity(extractable);
  return { identity, id: await identityId(identity), agree: await rawPublic(identity.agree) };
}

test("base64url round-trips and rejects junk", () => {
  for (const n of [0, 1, 2, 3, 31, 70000]) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(Math.min(n, 65536)));
    assert.deepEqual(fromB64(toB64(bytes)), bytes);
  }
  assert.throws(() => fromB64("ab+c"));
  assert.throws(() => fromB64("a"));
});

test("a signed challenge proves the device ID, and only for that nonce", async () => {
  const a = await device();
  const pub = toB64(await rawPublic(a.identity.sign));
  const sig = await signChallenge(a.identity, "nonce-1");
  assert.equal(await verifyChallenge(pub, "nonce-1", sig), a.id);
  assert.equal(await verifyChallenge(pub, "nonce-2", sig), null);
  const b = await device();
  const other = toB64(await rawPublic(b.identity.sign));
  assert.equal(await verifyChallenge(other, "nonce-1", sig), null);
  assert.equal(await verifyChallenge("junk", "nonce-1", sig), null);
});

test("phone and PC derive the same key, and the relay can't redirect or alter messages", async () => {
  const phone = await device();
  const pc = await device(true);
  const k1 = await pairKey(phone.identity, pc.agree, phone.id, pc.id);
  const k2 = await pairKey(pc.identity, phone.agree, pc.id, phone.id);
  const body = await seal(k1, phone.id, pc.id, { t: "command", text: "open Notepad" });
  assert.deepEqual(await unseal(k2, phone.id, pc.id, body), { t: "command", text: "open Notepad" });
  // Wrong direction or a different recipient fails authentication.
  await assert.rejects(unseal(k2, pc.id, phone.id, body));
  const intruder = await device();
  await assert.rejects(unseal(k2, intruder.id, pc.id, body));
  // A flipped bit fails too.
  const bytes = fromB64(body);
  bytes[20] ^= 1;
  await assert.rejects(unseal(k2, phone.id, pc.id, toB64(bytes)));
  // A third device can't derive the pair's key.
  const k3 = await pairKey(intruder.identity, pc.agree, intruder.id, pc.id);
  await assert.rejects(unseal(k3, phone.id, pc.id, body));
});

test("channels keep order and reject replays and stale messages", async () => {
  const phone = await device();
  const pc = await device();
  const key = await pairKey(phone.identity, pc.agree, phone.id, pc.id);
  const out = new Channel(key, phone.id, pc.id);
  const into = new Channel(key, pc.id, phone.id);
  const sent = await Promise.all([out.send({ n: 1 }), out.send({ n: 2 }), out.send({ n: 3 })]);
  const got = await Promise.all(sent.map((b) => into.receive(b)));
  assert.deepEqual(got.map((m) => m.n), [1, 2, 3]);
  await assert.rejects(into.receive(sent[1]), /Replayed/);
  // A message from far in the past is refused even with a fresh counter.
  const old = new Channel(key, phone.id, pc.id, () => Date.now() - 10 * 60 * 1000);
  const fresh = new Channel(key, pc.id, phone.id);
  await assert.rejects(fresh.receive(await old.send({ n: 4 })), /too old/);
});

test("pair links round-trip and refuse malformed data", async () => {
  const pc = await device();
  const secret = randomToken();
  const link = pairLink("https://relay.example/", { id: pc.id, agree: toB64(pc.agree), secret });
  assert.ok(link.startsWith("https://relay.example/#p="));
  const read = readPairLink(link.split("#p=")[1]);
  assert.deepEqual(read, { id: pc.id, k: toB64(pc.agree), s: secret });
  assert.throws(() => readPairLink(toB64(new TextEncoder().encode('{"v":1}'))));
  assert.throws(() => readPairLink("!!"));
});

test("an exported identity imports with the same ID", async () => {
  const pc = await device(true);
  const again = await importIdentity(JSON.parse(JSON.stringify(await exportIdentity(pc.identity))));
  assert.equal(await identityId(again), pc.id);
});

test("sameToken compares exactly", () => {
  assert.equal(sameToken("abc", "abc"), true);
  assert.equal(sameToken("abc", "abd"), false);
  assert.equal(sameToken("abc", "ab"), false);
  assert.equal(sameToken(undefined, "ab"), false);
});
