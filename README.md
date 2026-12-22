<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/readme-header-dark.svg">
    <img src="brand/readme-header-light.svg" width="500" alt="TellPC: Control your PC from anywhere using voice from your phone">
  </picture>
</p>

<p align="center">Tell your computer what to do, by voice or text. An AI agent on your PC does the work,<br>and asks you before anything important.</p>

<p align="center">
  <a href="https://github.com/Shifatunnabi/tellpc/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Shifatunnabi/tellpc?color=7c6cff&label=download"></a>
  <a href="https://github.com/Shifatunnabi/tellpc/actions/workflows/test.yml"><img alt="Tests" src="https://github.com/Shifatunnabi/tellpc/actions/workflows/test.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-4f46e5"></a>
  <img alt="Windows 10/11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-2b2b3c">
  <a href="#linux-desktops"><img alt="Linux: GNOME, X11, Hyprland" src="https://img.shields.io/badge/Linux-GNOME%20%7C%20X11%20%7C%20Hyprland-2b2b3c"></a>
  <img alt="Status: public beta" src="https://img.shields.io/badge/status-public%20beta-f5b14c">
</p>

<p align="center">
  <a href="https://tellpc.seltiv.com"><b>Website</b></a> ·
  <a href="https://github.com/Shifatunnabi/tellpc/releases/latest"><b>Download for Windows</b></a> ·
  <a href="#linux-desktops"><b>Linux</b></a> ·
  <a href="https://tellpc.seltiv.com/app/"><b>Phone app</b></a> ·
  <a href="SECURITY.md">Security</a>
</p>

---

You're out, and the file you need is on your PC. Open TellPC on your phone and say it:

> *"Open Downloads, find the March invoice and email it to Sam."*

Your PC opens the folder, finds the file, writes the email, and stops to ask before it hits **Send**, with a picture of exactly where it's about to click. Tap **Allow**, and a moment later you get the answer and a screenshot of your screen.

No remote desktop to squint at. No mouse to drag with your thumb. **You say what you want; your PC does it.**

<p align="center">
  <img src="media/videos/tellpc-hero.gif" width="720" alt="Animation: a request is spoken on the phone, the PC does the work, the phone asks for approval and shows the result">
</p>

## Why TellPC

- **Talk or type.** Hold the microphone and speak, and a live voice meter shows it's listening; let go and it's sent. Or just type. Either way it's one sentence, not a hundred taps.
- **Any app on your PC.** "Open Paint", "open GitHub Desktop": TellPC finds any app in your Start menu, not just a built-in list, and can press any key or shortcut, the Windows key included. Missing an app? Ask it to install one: it uses Windows' own installer (winget) in Terminal, and asks you on your phone first.
- **It asks when it matters.** Anything that could send, pay, delete, run a command, move or agree to something waits for **your Allow** on the phone. Everything else just runs.
- **You can always stop it.** Tap **Stop** on your phone. At the PC, a banner shows while TellPC works, moving the mouse pauses it, and one switch turns remote control off.
- **Encrypted end to end.** Your phone and PC share a key nobody else has, including the relay in the middle.
- **Your AI, your choice.** Use the **ChatGPT plan** you already pay for, and pick which ChatGPT model it uses, or keep everything on your PC with a **local model** (Ollama, LM Studio and other OpenAI-compatible servers).
- **Nothing to install on the phone.** It's a web app: scan a QR code and you're in. After pairing it offers to add itself to your home screen (on iPhone, it shows how to add it first, since Safari keeps home-screen apps separate). One phone can control several PCs: the app opens on **Which PC?** so you always choose which one you're talking to, and its built-in scanner adds the next PC without leaving the app.
- **You can see who's driving.** While a request runs, TellPC's own animated pointer replaces the normal one and glides to wherever the agent is working: thinking, moving, clicking, typing, and an amber "waiting for you" when it needs your Allow.
- **Free and open source.** MIT licensed, no account, no subscription.

## See it in action

<p align="center">
  <a href="media/videos/tellpc-paint.mp4"><img src="media/videos/tellpc-paint.gif" width="640" alt="TellPC opens Paint and draws a smiley face"></a><br>
  <b>Voice, from anywhere</b><br>
  Hold the mic on your phone and say it. The agent on your PC opens Paint and draws a smiley face, and your phone tells you when it's done.
</p>

<p align="center">
  <a href="media/videos/tellpc-email.mp4"><img src="media/videos/tellpc-email.gif" width="640" alt="TellPC waits for your Allow before sending an email"></a><br>
  <b>You approve what matters</b><br>
  It writes the email and attaches the invoice, then stops. Nothing is sent until you tap Allow on your phone.
</p>

<p align="center">
  <a href="media/videos/tellpc-install.mp4"><img src="media/videos/tellpc-install.gif" width="640" alt="TellPC installs VLC with winget after you allow it"></a><br>
  <b>Any app, even new ones</b><br>
  Ask for an app you don't have. It installs it with Windows' own installer (winget), only after you say yes, then opens it.
</p>

Click one to open the full-size video, or watch them on the [TellPC website](https://tellpc.seltiv.com/#demo). The videos are animations of the real app, made with [`media/demo.html`](media/demo.html) (`node media/render.mjs` records them, and `node media/record-hero.mjs` records the animation at the top).

## The TellPC pointer

While a request runs, TellPC swaps your normal cursor for its own pointer, so you always know when the agent is in control. The pointer glides to wherever the agent is working, and its animation tells you what it is doing.

<p align="center">
  <img src="brand/pointer-phases.svg" width="900" alt="The TellPC pointer in six phases: idle, thinking, moving, clicking, typing, waiting for you">
</p>

| Phase | What you see | What it means |
| --- | --- | --- |
| Idle | A slow pulse on the signal arcs | TellPC is ready and nothing is running |
| Thinking | Two dots orbit the pointer | The AI is reading your screen and planning the next step |
| Moving | The arcs flicker as it glides | It is travelling to the next button or window |
| Clicking | It presses in and sends out a green ripple | It is clicking right where the ripple starts |
| Typing | Three dots bounce beside it | It is typing or pressing keys in the focused window |
| Waiting for you | It turns amber with a phone badge | A step needs your Allow on your phone before it goes on |

Your own cursor comes back the moment the request ends, and moving your mouse during a request is always safe: the pointer follows you. The AI never sees the pointer in its screenshots, and you can turn it off in Settings under **TellPC pointer**.

## Get started

1. **Install TellPC on your PC.** [Download the installer](https://github.com/Shifatunnabi/tellpc/releases/latest) (Windows 10/11, 64-bit). On Linux, run it from source: see [Linux desktops](#linux-desktops).
   > The installer isn't code-signed yet. If Windows shows *"Windows protected your PC"*, choose **More info → Run anyway**.
2. **Choose your AI.** Sign in with ChatGPT (and choose a model, or leave it on Automatic), or pick a local model. TellPC tests the connection for you. You can change it any time in the desktop app's **AI model** tab.
3. **Pair your phone.** Point your phone's camera at the QR code and tap the link, or, once the app is on your phone, tap **Add a PC** to scan with its own camera. Then click **Allow** on the PC.

That's it. TellPC lives in the tray, updates itself, and can start with Windows (Settings → Start with Windows).

**Good to know:** the PC has to be on, awake and unlocked while you're away, since the agent can't click on a lock screen.

### Known limits (public beta)

TellPC is new. It works, and it's getting better every week, but expect rough edges:

- **Windows installer or [Linux from source](#linux-desktops)** for the PC. The phone side works on any modern phone browser.
- **The installer isn't code-signed yet**, so Windows shows a warning the first time (see above).
- **ChatGPT is the most capable choice.** Small local models (Ollama) are slower and handle simple, one-step requests best.
- **The PC must stay unlocked**, and the agent pauses the moment you touch the mouse or keyboard there.
- **Voice uses your phone's own speech recognition**, so it depends on your browser (Chrome on Android, Safari on iPhone).

Found a bug or have an idea? [Open an issue](https://github.com/Shifatunnabi/tellpc/issues/new/choose). It really helps.

## How it works

```
  Your phone                      Relay                         Your PC
 ─────────────          ─────────────────────────       ───────────────────────────
  text or voice  ──►    passes sealed messages    ──►   TellPC desktop app
  (encrypted)           it can't read                    └► Opensky + your AI
                                                          └► clicks, types, checks
  steps, Allow   ◄──    passes sealed messages    ◄──   progress, approvals,
  cards, answer         it can't read                    answer, screenshot
```

- **The phone app** sends your request and shows what comes back. No AI runs on the phone. Voice is turned into text by your phone's own speech recognition, and only the text is sent.
- **The relay** (a free Cloudflare Worker) connects phones and PCs. Both sides connect *out* to it, so there's no port forwarding and nothing exposed on your home network. Every message is sealed end to end.
- **The desktop app** runs your request through [Opensky](https://github.com/saadkamal/opensky), the open-source desktop agent, with the AI you chose. It captures the screen, routes approvals to your phone, and shows the banner and pointer while it works.

## Safety

| | |
|---|---|
| **Pairing** | A one-time QR code (valid for 10 minutes) **and** a click on Allow at the PC. Remove any phone from the Devices page at any time. |
| **Encryption** | Each phone and PC derive their own AES-256-GCM key (P-256 ECDH, HKDF). Messages are bound to sender and recipient and can't be read, changed, redirected or replayed by the relay. |
| **Approvals** | Opensky's own rules decide what matters. Those steps wait for an explicit Allow from the phone that asked; silence, a timeout or a lost connection never approves. Prefer to approve everything? Switch to *Every click and keystroke* in Settings. |
| **At the PC** | A "Controlled remotely" banner with Stop, a pause when the mouse moves, a remote-control switch, and an activity log of every request. |
| **On disk** | The PC's private keys and any server key are encrypted through Electron safeStorage (Windows DPAPI or a Linux keyring). The phone's keys can't be exported from the browser. |
| **Your screen** | With ChatGPT, the agent's screenshots go from your PC to OpenAI. With a local model, they never leave your computer. They never pass through the relay. |

Full details and how to report a vulnerability: [SECURITY.md](SECURITY.md).

## What's inside

| Folder | What it is |
|---|---|
| [`bridge/`](bridge) | The desktop app (Electron): setup, dashboard, tray, pointer, and the bridge that runs requests through Opensky |
| [`web/`](web) | The phone app: an installable web app for any phone |
| [`relay/`](relay), [`cloudflare/`](cloudflare) | The relay, as a Node server and as a Cloudflare Worker (plus `forwarder.mjs`, which sends the old `tellpc.shifatdev.workers.dev` address to the new one) |
| [`shared/`](shared) | End-to-end encryption and the relay client, used by every part |
| [`ui/`](ui) | The shared design system (Tailwind) |
| [`site/`](site) | The landing page |
| [`brand/`](brand) | Logo and icons |
| [`media/`](media) | Demo videos and the animation they're recorded from |
| [`docs/HOW-IT-WORKS.md`](docs/HOW-IT-WORKS.md) | The whole project explained in plain language: pieces, flows, files, costs, risks |

Opensky is pinned in [`opensky.lock.json`](opensky.lock.json) (currently 0.9.7) and fetched into `vendor/opensky` unmodified. TellPC only uses it through its own adapter, checked by compatibility tests.

## Run from source

Needs Windows 10/11 or [Linux](#linux-desktops), [Node.js](https://nodejs.org) 22.13+ and git.

```sh
npm install
npm run setup     # fetches the pinned Opensky, installs the desktop app and Electron
npm run build:ui
npm test

npm run bridge    # starts the desktop app
```

The desktop app uses the public relay by default. To work on everything locally:

```sh
npm run relay     # local relay and phone app at http://localhost:8787
```

```powershell
$env:TELLPC_RELAY_URL="ws://127.0.0.1:8787/relay"; $env:TELLPC_PUBLIC_URL="http://localhost:8787"; npm run bridge
```

Phone browsers only allow the app's encryption on HTTPS pages (or `localhost`), so test on a real phone through the hosted relay or a tunnel such as `ngrok http 8787`.

### Linux desktops

Run the source commands above from your graphical session with an unlocked Secret Service or KWallet keyring. Use a desktop with tray support to reach TellPC after closing its window. Running the bridge again reopens the dashboard.

- **GNOME Wayland** on Ubuntu needs `python3-gi gir1.2-gst-plugins-base-1.0 gstreamer1.0-pipewire gir1.2-atspi-2.0`. Select one display and enable **Allow Remote Interaction** in the desktop portal prompt on the PC. Screen capture and input share this permission. Sharing ends on exit or after 90 seconds of inactivity. TellPC keeps any GNOME restore token in memory until Stop, disable or exit. A later request can prompt again. Model typing pauses if AT-SPI cannot identify a single active window.
- **X11** uses `xdotool` and `ffmpeg` with X11 capture support.
- **Hyprland** uses one active output, `hyprctl`, `grim`, `wtype`, XWayland and `wlrctl`.

Linux uses the normal system pointer and Opensky's supported apps and shortcuts. Start menu lookup, winget, automatic updates and login settings are Windows features. The status banner may appear in Linux screenshots.

### Useful scripts

| Command | What it does |
|---|---|
| `npm test` | Encryption, relay and Opensky compatibility tests |
| `npm run dist` | Builds the Windows installer into `dist/` |
| `npm run dev:relay` | Runs the Cloudflare relay locally |
| `npm run deploy:relay` | Deploys the relay, phone app and landing page to Cloudflare |
| `node scripts/check-relay.mjs <url>` | Checks any relay from the outside |

### Releasing

Bump the version in `package.json` and `bridge/package.json`, then push a tag:

```sh
git tag v0.2.3 && git push origin v0.2.3
```

GitHub Actions runs the tests, builds the installer and publishes **TellPC v0.2.3**. Installed copies update themselves.

### Updating Opensky

Change [`opensky.lock.json`](opensky.lock.json), run `npm run setup`, then `npm test`. The tests in [`test/opensky-contract.test.mjs`](test/opensky-contract.test.mjs) name anything TellPC relies on that changed, and the desktop app refuses to start on a version that doesn't match the lock.

### Run your own relay

The relay can't read messages, so you don't have to trust whoever hosts it, but you can run your own: deploy [`cloudflare/worker.mjs`](cloudflare/worker.mjs) to your own Cloudflare account (`npx wrangler login`, remove the `account_id` and `routes` lines from `wrangler.toml` that point at TellPC's own account and domain, then `npm run deploy:relay`), or run `npm run relay` behind HTTPS anywhere. Then point the desktop app at it with `relayUrl` and `publicUrl` in its settings file.

## Roadmap

- [x] Text requests from the phone, end-to-end encrypted
- [x] Desktop app with setup, pairing and dashboard
- [x] ChatGPT, Ollama and custom servers
- [x] Several PCs per phone
- [x] Hold-to-talk voice
- [x] The TellPC pointer
- [x] Opens any installed app, presses any shortcut, and installs apps with winget (after you allow it)
- [x] Choose your ChatGPT model
- [x] QR scanner in the phone app, and the phone app on your home screen
- [x] New desktop design: atmospheric backdrop, glass panels, splash screen
- [x] Public beta at [tellpc.seltiv.com](https://tellpc.seltiv.com)
- [x] Linux desktops (GNOME on Wayland, X11, Hyprland), run from source
- [ ] Linux installer
- [ ] Live screen view from the phone
- [ ] Claude through an API key
- [ ] Signed installer
- [ ] macOS

Ideas and bug reports are welcome in [Issues](https://github.com/Shifatunnabi/tellpc/issues).

## Credits

TellPC is built on **[Opensky](https://github.com/saadkamal/opensky)** by Saad Kamal and contributors, which does the hard part: understanding the screen and acting on it safely. TellPC is an independent project and isn't affiliated with Opensky or OpenAI.

## License

[MIT](LICENSE). Opensky is also MIT licensed; any build that bundles it includes its license notice.
