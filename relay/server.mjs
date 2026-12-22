// The relay: serves the phone web app and passes sealed messages between
// paired devices. It checks who is connected, but it can't read or change
// what they send each other.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { randomToken, verifyChallenge } from "../shared/crypto.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const folders = {
  site: path.join(root, "site"),
  web: path.join(root, "web"),
  shared: path.join(root, "shared"),
};

const types = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".woff2": "font/woff2",
};

const securityHeaders = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; " +
    "style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": "camera=(self), geolocation=(), microphone=(self)",
};

const LIMITS = {
  maxPayload: 4 * 1024 * 1024, // a screenshot is about 0.3 MB
  authTimeout: 10_000,
  rate: 40, // messages per second, per connection
  burst: 80,
  presenceIds: 20,
};

async function serveStatic(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, securityHeaders).end();
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, "http://relay").pathname);
  } catch {
    res.writeHead(400, securityHeaders).end();
    return;
  }
  // The same layout as the Cloudflare relay: landing page at /, phone app at /app/.
  if (pathname === "/app") {
    res.writeHead(301, { ...securityHeaders, Location: "/app/" }).end();
    return;
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const [base, rest] = pathname.startsWith("/shared/")
    ? [folders.shared, pathname.slice("/shared/".length)]
    : pathname.startsWith("/app/")
      ? [folders.web, pathname.slice("/app/".length)]
      : [folders.site, pathname.slice(1)];
  const file = path.resolve(base, rest);
  const type = types[path.extname(file)];
  if (!type || !file.startsWith(base + path.sep)) {
    res.writeHead(404, securityHeaders).end("Not found");
    return;
  }
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { ...securityHeaders, "Content-Type": type, "Cache-Control": "no-cache" });
    res.end(req.method === "HEAD" ? undefined : data);
  } catch {
    res.writeHead(404, securityHeaders).end("Not found");
  }
}

export function createRelay({ port = 8787, host = "127.0.0.1", log = console.log } = {}) {
  const clients = new Map(); // device ID -> socket
  const server = http.createServer((req, res) => {
    if (new URL(req.url, "http://relay").pathname === "/health") {
      res.writeHead(200, { ...securityHeaders, "Content-Type": "text/plain" }).end("ok");
      return;
    }
    serveStatic(req, res).catch(() => res.writeHead(500, securityHeaders).end());
  });
  const wss = new WebSocketServer({ server, path: "/relay", maxPayload: LIMITS.maxPayload });

  const send = (ws, message) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  };

  wss.on("connection", (ws) => {
    const nonce = randomToken(24);
    let id = null;
    let authenticating = false;
    let tokens = LIMITS.burst;
    let last = Date.now();
    ws.alive = true;
    ws.on("pong", () => (ws.alive = true));
    const timer = setTimeout(() => ws.close(4001, "Sign in took too long"), LIMITS.authTimeout);
    send(ws, { op: "challenge", nonce });

    ws.on("message", async (data, binary) => {
      if (binary) return ws.close(4002, "Text only");
      const now = Date.now();
      tokens = Math.min(LIMITS.burst, tokens + ((now - last) * LIMITS.rate) / 1000);
      last = now;
      if (tokens < 1) return send(ws, { op: "error", message: "Too many messages" });
      tokens--;
      let message;
      try {
        message = JSON.parse(data);
      } catch {
        return ws.close(4003, "Bad JSON");
      }

      if (!id) {
        if (authenticating) return;
        if (message.op !== "auth" || typeof message.pub !== "string" || typeof message.sig !== "string")
          return ws.close(4004, "Sign in first");
        authenticating = true;
        const verified = await verifyChallenge(message.pub, nonce, message.sig);
        if (!verified) return ws.close(4005, "Bad signature");
        clearTimeout(timer);
        id = verified;
        clients.get(id)?.close(4006, "Signed in elsewhere");
        clients.set(id, ws);
        log(`relay: ${id.slice(0, 8)} connected (${clients.size} online)`);
        return send(ws, { op: "ready", id });
      }

      if (message.op === "send") {
        if (typeof message.to !== "string" || message.body == null) return;
        const target = clients.get(message.to);
        if (!target) return send(ws, { op: "offline", to: message.to });
        return send(target, { op: "msg", from: id, body: message.body });
      }
      if (message.op === "presence" && Array.isArray(message.ids)) {
        const online = {};
        for (const other of message.ids.slice(0, LIMITS.presenceIds))
          if (typeof other === "string") online[other] = clients.has(other);
        return send(ws, { op: "presence", online });
      }
    });

    ws.on("close", () => {
      clearTimeout(timer);
      if (id && clients.get(id) === ws) {
        clients.delete(id);
        log(`relay: ${id.slice(0, 8)} left (${clients.size} online)`);
      }
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) {
        ws.terminate();
        continue;
      }
      ws.alive = false;
      ws.ping();
    }
  }, 30_000);

  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const address = server.address();
      resolve({
        port: address.port,
        clients,
        close: () =>
          new Promise((done) => {
            clearInterval(heartbeat);
            for (const ws of wss.clients) ws.terminate();
            wss.close();
            server.close(() => done());
          }),
      });
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || "127.0.0.1";
  createRelay({ port, host }).then(({ port: actual }) =>
    console.log(`TellPC relay on http://${host === "0.0.0.0" ? "localhost" : host}:${actual}`),
  );
}
