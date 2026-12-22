// The old address, tellpc.shifatdev.workers.dev, now only forwards to
// tellpc.seltiv.com. Pages and the phone app redirect (a pairing link's #p=
// fragment stays on the URL through the redirect, so old QR codes still work).
// Relay connections from PCs that haven't updated yet pass straight through,
// so they reach the same relay as everyone else.
// Deploy: npx wrangler deploy -c wrangler.forwarder.toml
const TARGET = "https://tellpc.seltiv.com";

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const to = TARGET + url.pathname + url.search;
    if (url.pathname === "/relay" || url.pathname === "/health") return fetch(new Request(to, request));
    return Response.redirect(to, 301);
  },
};
