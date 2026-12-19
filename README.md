<p align="center">
  <img src="brand/png/tellpc-192.png" width="96" height="96" alt="TellPC logo">
</p>

<h1 align="center">TellPC</h1>

<p align="center"><b>Tell your PC what to do, from your phone.</b><br>
An AI agent on your computer does the work, and asks before anything important.</p>

---

You're out, and the file you need is on your PC. With TellPC you text your computer from your phone, for example *"open Downloads, find the March invoice and email it to accounts@studio.co"*. An AI agent on your PC opens the apps, finds the file and does the clicking. Before anything that could send, pay or delete, it asks you on your phone, with a picture of exactly where it will click.

TellPC is the secure remote-control layer around [Opensky](https://github.com/saadkamal/opensky), the open-source desktop agent. Opensky and your chosen AI do the thinking and the clicking; TellPC gets your request there and back safely.

**Status:** early preview. Text requests work end to end on Windows. Voice and a live screen view are next.

## How it works

```
Phone (web app) ──(end-to-end encrypted)──► Relay ◄──(outbound only)── PC bridge ──► Opensky + your AI ──► your desktop
```

| Part | Folder | What it does |
|---|---|---|
| Phone app | `web/` | Installable web app: send requests, see each step and a screenshot, Allow or Deny, Stop. No AI runs on the phone. |
| Relay | `relay/` | Serves the phone app and passes sealed messages between paired devices. It can't read them. |
| PC bridge | `bridge/` | Electron tray app. Runs requests through Opensky's headless session, captures the screen, and routes approvals to the phone. |
| Shared | `shared/` | End-to-end encryption and the relay client, used by all three. |
| Landing page | `site/` | The static website. |

Opensky stays unmodified in `vendor/opensky`, pinned to the version in [`opensky.lock.json`](opensky.lock.json).

## Safety

- **Pairing:** the PC shows a QR code with its public key and a one-time secret. The phone proves it has the secret, and **someone at the PC must click Allow**.
- **End-to-end encryption:** each phone–PC pair derives its own AES-256-GCM key (P-256 ECDH and HKDF). Messages are bound to their sender and recipient and carry a growing counter, so the relay can't read, change, redirect or replay them.
- **Asks when it matters:** using Opensky's own rules, any step that could pay, delete, send, run a command, record, move or agree to something waits for **Allow on the phone that asked**. A timeout or a lost connection never approves. You can switch to asking about every click and keystroke in the tray.
- **At the PC:** a "Controlled remotely" banner with a Stop button shows while a request runs, moving the mouse pauses the agent, and the tray has a kill switch and a list of paired phones.
- **Storage:** the PC's private keys are encrypted with Windows DPAPI; the phone's keys are non-extractable in the browser. Every request is logged on the PC.

More in [SECURITY.md](SECURITY.md).

## Get started

1. **Install TellPC on your PC** (Windows 10/11). It lives in the tray.
2. **Choose your AI:** your ChatGPT plan, or a free local model that keeps everything on your computer.
3. **Pair your phone:** choose **Pair a phone…** in the tray, scan the QR code with your phone's camera, and click **Allow** on the PC. Add the page to your home screen.

Nothing to install from an app store, no account, no router setup.

> **Early preview:** the Windows installer and the hosted relay aren't published yet. Until then, run TellPC from source (below).

## Run from source

For development, or to try TellPC before the installer is out. Needs Windows 10/11, [Node.js](https://nodejs.org) 22.13 or newer, git, and an AI:

- **ChatGPT:** install the [Opensky](https://github.com/saadkamal/opensky/releases) desktop app once and choose *Use ChatGPT*. TellPC reuses that sign-in for now.
- **Local:** install [Ollama](https://ollama.com) and run `ollama pull qwen3-vl:2b-instruct`, then choose it in the tray under **AI**.

```sh
npm install
npm run setup    # fetches the pinned Opensky into vendor/opensky, installs the bridge
npm test

npm run relay    # terminal 1: http://localhost:8787
npm run bridge   # terminal 2: the TellPC icon appears in the tray
```

Choose **Pair a phone…** in the tray. To try the phone app on the same PC, open the link shown under the QR code in a desktop browser.

### Testing with a real phone

Phone browsers only allow the app's encryption on HTTPS pages (`localhost` is the only exception). The released app uses the hosted relay, which already has HTTPS. When you run your own relay locally, give it a temporary HTTPS address with a tunnel such as [ngrok](https://ngrok.com) (`ngrok http 8787`), set `publicUrl` in the bridge's settings file (tray → **Open settings file**) to that address, and restart the bridge.

`start-tellpc.ps1` starts the relay, a tunnel and the bridge together. Put your tunnel domain in `tellpc.local.json` (not committed): `{ "ngrokDomain": "your-domain.ngrok-free.dev" }`.

### Running your own relay

By default the bridge uses the public relay at `https://tellpc.shifatdev.workers.dev`. The relay can't read messages, so you don't have to trust whoever hosts it, but you can run your own:

- **Cloudflare Workers (free plan):** `npx wrangler login`, then `npm run deploy:relay`. The code is in `cloudflare/worker.mjs`; `npm run dev:relay` runs it locally.
- **Any Node.js host:** `npm run relay`, behind HTTPS.

Then set the bridge's `relayUrl` (`wss://<host>/relay`) and `publicUrl` (`https://<host>`) in its settings file. `node scripts/check-relay.mjs https://<host>` checks any relay from the outside.

## Updating Opensky

TellPC uses parts of Opensky's internals, so it runs only on the locked version. To move to a new one, change `opensky.lock.json`, run `npm run setup`, then `npm test`. The tests in `test/opensky-contract.test.mjs` name anything the bridge relies on that changed. The bridge refuses to start on a version that doesn't match the lock.

## License

MIT. See [LICENSE](LICENSE). TellPC is an independent project built on Opensky by Saad Kamal and contributors, and isn't affiliated with Opensky or OpenAI.
