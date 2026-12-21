// The TellPC relay on Cloudflare Workers, free plan.
//
// Same job and protocol as relay/server.mjs: serve the phone app, check who
// each device is, and pass sealed messages between paired devices. It can't
// read them. One Durable Object (Hub) holds every connection, using the
// WebSocket hibernation API so idle connections cost nothing.
import { randomToken, verifyChallenge } from "../shared/crypto.mjs";

const LIMITS = {
  // Workers accept WebSocket messages up to 1 MiB. A screenshot is about 0.3 MB.
  maxMessage: 1024 * 1024,
  authTimeout: 10_000,
  rate: 40, // messages per second, per connection
  burst: 80,
  presenceIds: 20,
};

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; " +
    "style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(self), geolocation=(), microphone=(self)",
};

function withHeaders(response) {
  const out = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  out.headers.set("Cache-Control", "no-cache");
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/relay") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
        return new Response("Expected a WebSocket", { status: 426 });
      return env.HUB.get(env.HUB.idFromName("hub")).fetch(request);
    }
    if (url.pathname === "/health") return withHeaders(new Response("ok"));
    if (request.method !== "GET" && request.method !== "HEAD")
      return withHeaders(new Response(null, { status: 405 }));
    return withHeaders(await env.ASSETS.fetch(request));
  },
};

export class Hub {
  constructor(state) {
    this.state = state;
  }

  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    const nonce = randomToken(24);
    server.serializeAttachment({
      nonce,
      id: null,
      since: Date.now(),
      tokens: LIMITS.burst,
      last: Date.now(),
    });
    server.send(JSON.stringify({ op: "challenge", nonce }));
    // Close connections that never sign in.
    if (!(await this.state.storage.getAlarm())) await this.state.storage.setAlarm(Date.now() + LIMITS.authTimeout);
    return new Response(null, { status: 101, webSocket: client });
  }

  signedIn(id) {
    return this.state.getWebSockets().filter((ws) => ws.deserializeAttachment()?.id === id);
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== "string") return ws.close(4002, "Text only");
    if (data.length > LIMITS.maxMessage) return ws.close(1009, "Message too large");
    const me = ws.deserializeAttachment();
    const now = Date.now();
    me.tokens = Math.min(LIMITS.burst, me.tokens + ((now - me.last) * LIMITS.rate) / 1000);
    me.last = now;
    if (me.tokens < 1) {
      ws.serializeAttachment(me);
      return ws.send(JSON.stringify({ op: "error", message: "Too many messages" }));
    }
    me.tokens--;
    ws.serializeAttachment(me);

    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return ws.close(4003, "Bad JSON");
    }

    if (!me.id) {
      if (me.authenticating) return;
      if (message.op !== "auth" || typeof message.pub !== "string" || typeof message.sig !== "string")
        return ws.close(4004, "Sign in first");
      ws.serializeAttachment({ ...me, authenticating: true });
      const id = await verifyChallenge(message.pub, me.nonce, message.sig);
      if (!id) return ws.close(4005, "Bad signature");
      for (const older of this.signedIn(id)) older.close(4006, "Signed in elsewhere");
      ws.serializeAttachment({ ...ws.deserializeAttachment(), id, authenticating: false });
      return ws.send(JSON.stringify({ op: "ready", id }));
    }

    if (message.op === "send") {
      if (typeof message.to !== "string" || message.body == null) return;
      const target = this.signedIn(message.to)[0];
      if (!target) return ws.send(JSON.stringify({ op: "offline", to: message.to }));
      try {
        target.send(JSON.stringify({ op: "msg", from: me.id, body: message.body }));
      } catch {
        ws.send(JSON.stringify({ op: "offline", to: message.to }));
      }
      return;
    }
    if (message.op === "presence" && Array.isArray(message.ids)) {
      const online = {};
      const ids = new Set(this.state.getWebSockets().map((s) => s.deserializeAttachment()?.id).filter(Boolean));
      for (const other of message.ids.slice(0, LIMITS.presenceIds))
        if (typeof other === "string") online[other] = ids.has(other);
      return ws.send(JSON.stringify({ op: "presence", online }));
    }
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 ? 1000 : code, "Closed");
    } catch {}
  }

  async webSocketError() {}

  async alarm() {
    const now = Date.now();
    let waiting = false;
    for (const ws of this.state.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a?.id) continue;
      if (now - a.since >= LIMITS.authTimeout) ws.close(4001, "Sign in took too long");
      else waiting = true;
    }
    if (waiting) await this.state.storage.setAlarm(now + LIMITS.authTimeout);
  }
}
