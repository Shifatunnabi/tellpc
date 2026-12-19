// End-to-end encryption shared by the phone app, the PC bridge and the relay.
// Only Web Crypto is used, so this file runs unchanged in browsers and Node 22+.
//
// Each device has two P-256 key pairs:
//   sign:  proves the device's identity to the relay (ECDSA)
//   agree: derives the key a phone and a PC share (ECDH, then HKDF)
// A device's ID is the first 16 bytes of SHA-256 over its public signing key.
// The relay only routes sealed messages. It can't read or forge them.

const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const SIGN = { name: "ECDSA", namedCurve: "P-256" };
const AGREE = { name: "ECDH", namedCurve: "P-256" };
const AUTH_PREFIX = "tellpc-relay-v1:";
// How far apart the phone's and the PC's clocks may be.
const MAX_SKEW_MS = 5 * 60 * 1000;

export function toB64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = "";
  for (let i = 0; i < u8.length; i += 0x8000)
    text += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromB64(text) {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1)
    throw Error("Bad encoding");
  const padded = text.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function randomToken(bytes = 16) {
  return toB64(globalThis.crypto.getRandomValues(new Uint8Array(bytes)));
}

// Constant time for equal-length strings.
export function sameToken(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// The phone keeps its private keys non-extractable in IndexedDB. The PC
// passes extractable = true so it can store them, encrypted, on disk.
export async function createIdentity(extractable = false) {
  return {
    sign: await subtle.generateKey(SIGN, extractable, ["sign", "verify"]),
    agree: await subtle.generateKey(AGREE, extractable, ["deriveBits"]),
  };
}

export async function exportIdentity({ sign, agree }) {
  return {
    sign: {
      private: await subtle.exportKey("jwk", sign.privateKey),
      public: await subtle.exportKey("jwk", sign.publicKey),
    },
    agree: {
      private: await subtle.exportKey("jwk", agree.privateKey),
      public: await subtle.exportKey("jwk", agree.publicKey),
    },
  };
}

export async function importIdentity(json) {
  return {
    sign: {
      privateKey: await subtle.importKey("jwk", json.sign.private, SIGN, false, ["sign"]),
      publicKey: await subtle.importKey("jwk", json.sign.public, SIGN, true, ["verify"]),
    },
    agree: {
      privateKey: await subtle.importKey("jwk", json.agree.private, AGREE, false, ["deriveBits"]),
      publicKey: await subtle.importKey("jwk", json.agree.public, AGREE, true, []),
    },
  };
}

export async function rawPublic(keyPair) {
  return new Uint8Array(await subtle.exportKey("raw", keyPair.publicKey));
}

export async function deviceId(signPublicRaw) {
  const hash = new Uint8Array(await subtle.digest("SHA-256", signPublicRaw));
  return toB64(hash.subarray(0, 16));
}

export async function identityId(identity) {
  return deviceId(await rawPublic(identity.sign));
}

export async function signChallenge(identity, nonce) {
  const signature = await subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    identity.sign.privateKey,
    encoder.encode(AUTH_PREFIX + nonce),
  );
  return toB64(signature);
}

// Returns the device ID the signature proves, or null.
export async function verifyChallenge(publicB64, nonce, signatureB64) {
  try {
    const raw = fromB64(publicB64);
    if (raw.length !== 65) return null;
    const key = await subtle.importKey("raw", raw, SIGN, false, ["verify"]);
    const ok = await subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      fromB64(signatureB64),
      encoder.encode(AUTH_PREFIX + nonce),
    );
    return ok ? deviceId(raw) : null;
  } catch {
    return null;
  }
}

// The AES key one phone and one PC share. Both sides derive the same key.
export async function pairKey(identity, theirAgreeRaw, myId, theirId) {
  const theirs = await subtle.importKey("raw", theirAgreeRaw, AGREE, false, []);
  const bits = await subtle.deriveBits({ name: "ECDH", public: theirs }, identity.agree.privateKey, 256);
  const base = await subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  const [a, b] = [myId, theirId].sort();
  return subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("tellpc-pair-v1"),
      info: encoder.encode(a + "|" + b),
    },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

// The sender and recipient are bound into each message, so the relay can't
// redirect one device's message to another.
export async function seal(key, from, to, message) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(
    await subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(from + ">" + to) },
      key,
      encoder.encode(JSON.stringify(message)),
    ),
  );
  const out = new Uint8Array(iv.length + sealed.length);
  out.set(iv);
  out.set(sealed, iv.length);
  return toB64(out);
}

export async function unseal(key, from, to, body) {
  const bytes = fromB64(body);
  if (bytes.length < 29) throw Error("Message too short");
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: encoder.encode(from + ">" + to) },
    key,
    bytes.subarray(12),
  );
  const message = JSON.parse(decoder.decode(plain));
  if (!message || typeof message !== "object" || Array.isArray(message)) throw Error("Bad message");
  return message;
}

// One direction-aware, ordered, replay-checked conversation between a phone
// and a PC. Every message carries a counter that has to keep growing.
export class Channel {
  constructor(key, myId, peerId, now = () => Date.now()) {
    Object.assign(this, { key, myId, peerId, now });
    this.lastOut = 0;
    this.lastIn = 0;
    this.sending = Promise.resolve();
    this.receiving = Promise.resolve();
  }
  // Resolves in call order, so sealed messages leave in the order they were sent.
  send(message) {
    const seq = Math.max(this.now() * 1000, this.lastOut + 1);
    this.lastOut = seq;
    const sealed = this.sending.then(() => seal(this.key, this.myId, this.peerId, { ...message, seq }));
    this.sending = sealed.catch(() => {});
    return sealed;
  }
  receive(body) {
    const opened = this.receiving.then(async () => {
      const message = await unseal(this.key, this.peerId, this.myId, body);
      if (!Number.isSafeInteger(message.seq) || message.seq <= this.lastIn)
        throw Error("Replayed or out-of-order message");
      if (Math.abs(message.seq / 1000 - this.now()) > MAX_SKEW_MS)
        throw Error("Message too old. Check the clocks on both devices.");
      this.lastIn = message.seq;
      return message;
    });
    this.receiving = opened.catch(() => {});
    return opened;
  }
}

// What the PC's QR code holds. It goes after "#", so browsers never send it to the server.
export function pairLink(base, { id, agree, secret }) {
  const payload = toB64(encoder.encode(JSON.stringify({ v: 1, id, k: agree, s: secret })));
  return base.replace(/\/+$/, "") + "/#p=" + payload;
}

export function readPairLink(fragment) {
  const data = JSON.parse(decoder.decode(fromB64(fragment)));
  const ok =
    data?.v === 1 &&
    /^[A-Za-z0-9_-]{22}$/.test(data.id) &&
    typeof data.k === "string" &&
    fromB64(data.k).length === 65 &&
    typeof data.s === "string" &&
    data.s.length >= 16;
  if (!ok) throw Error("This pairing link is not valid.");
  return { id: data.id, k: data.k, s: data.s };
}
