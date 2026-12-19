// Connects a device to the relay, proves its identity and reconnects when the
// connection drops. Uses the global WebSocket, so it runs in browsers and Node 22+.
import { identityId, rawPublic, signChallenge, toB64 } from "./crypto.mjs";

// The relay's close code when the same device connects again elsewhere.
export const REPLACED = 4006;

export class RelayClient {
  constructor(url, identity, handlers = {}) {
    this.url = url;
    this.identity = identity;
    this.handlers = handlers;
    this.ready = false;
    this.stopped = false;
    this.delay = 1000;
  }

  async start() {
    this.pub = toB64(await rawPublic(this.identity.sign));
    this.id = await identityId(this.identity);
    this.connect();
    return this.id;
  }

  connect() {
    if (this.stopped) return;
    const ws = new WebSocket(this.url);
    this.ws = ws;
    this.state("connecting");
    ws.onmessage = async (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.op === "challenge") {
        const sig = await signChallenge(this.identity, message.nonce);
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: "auth", pub: this.pub, sig }));
      } else if (message.op === "ready") {
        this.ready = true;
        this.delay = 1000;
        this.state("online");
      } else if (message.op === "msg") {
        this.handlers.onMessage?.(message.from, message.body);
      } else if (message.op === "offline") {
        this.handlers.onOffline?.(message.to);
      } else if (message.op === "presence") {
        this.handlers.onPresence?.(message.online || {});
      }
    };
    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ready = false;
      // The same device signed in from another tab or window. Reconnecting
      // here would push that one off, and the two would take turns forever.
      if (event.code === REPLACED) {
        this.state("replaced");
        return;
      }
      this.state("offline");
      if (this.stopped) return;
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, 30000);
    };
    ws.onerror = () => {};
  }

  // Reconnect now, for example when a phone app comes back to the foreground.
  // After "replaced", only an explicit takeOver() reconnects.
  wake() {
    if (this.stopped || this.ready || this.replaced) return;
    clearTimeout(this.retry);
    this.delay = 1000;
    try {
      this.ws?.close();
    } catch {}
    this.ws = null;
    this.connect();
  }

  // Use this tab or window again, pushing the other one off.
  takeOver() {
    this.replaced = false;
    this.wake();
  }

  state(value) {
    this.replaced = value === "replaced";
    this.handlers.onState?.(value);
  }

  send(to, body) {
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ op: "send", to, body }));
    return true;
  }

  presence(ids) {
    if (!this.ready) return false;
    this.ws.send(JSON.stringify({ op: "presence", ids }));
    return true;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.ws?.close();
  }
}
