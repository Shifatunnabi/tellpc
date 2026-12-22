# How TellPC works

A plain-language guide to the whole project: what it is, the pieces, how each
flow works, what lives where, and where the risks are. Written for anyone who
wants the big picture before reading code.

---

## 1. The product in one paragraph

TellPC lets you control your Windows PC from your phone by saying (or typing)
what you want. It doesn't stream your screen like remote desktop. Instead, an
**AI agent on the PC** looks at the screen and does the clicking and typing for
you. Anything risky (sending, paying, deleting, running commands) **waits for
your Allow on the phone**. It's free and open source (MIT), and it's built on
top of [Opensky](https://github.com/saadkamal/opensky), an open-source desktop
agent.

---

## 2. The four pieces

```
 ┌─────────────┐   encrypted messages    ┌───────────┐   encrypted messages    ┌───────────────────────┐
 │  Phone app  │ ──────────────────────▶ │   Relay   │ ──────────────────────▶ │  Desktop app (PC)     │
 │  (web app)  │ ◀────────────────────── │(Cloudflare│ ◀────────────────────── │  + Opensky agent      │
 └─────────────┘                         │  Worker)  │                         │  + AI (ChatGPT/Ollama)│
                                         └───────────┘                         └───────────────────────┘
        The website (landing page) and GitHub (code + releases) sit around these.
```

| Piece | What it is | Where it runs | Folder |
| --- | --- | --- | --- |
| **Desktop app** | The desktop program (Windows installer, or Linux from source): setup wizard, dashboard, tray icon, runs the agent | User's PC | `bridge/` |
| **Agent** | Opensky: sees the screen, decides steps, clicks and types | Inside the desktop app | `vendor/opensky/` (downloaded, not edited) |
| **Phone app** | A web app (PWA) you open in the browser and add to your home screen | User's phone | `web/` |
| **Relay** | A tiny server that passes sealed messages between phone and PC | Cloudflare Workers, at `tellpc.seltiv.com` | `cloudflare/`, `relay/` |
| **Website** | The landing page, plus the phone app at `/app/` | Cloudflare, same Worker | `site/` |
| **Shared code** | Encryption and message format used by both phone and PC | Both | `shared/` |

**Why a relay at all?** The phone and PC are usually on different networks, and
home routers block incoming connections. Both sides call out to the relay, and
it connects them. It **can't read anything**, because messages are encrypted
end to end.

---

## 3. The main flows

### A. Install and setup (first run)

1. The user downloads `TellPC-Setup-x.y.z.exe` from GitHub Releases. Windows
   shows an "unsigned" warning once, because the installer isn't code-signed yet.
2. The **setup wizard** opens: Welcome → **Choose your AI** → **Pair a phone** → Done.
3. **Choose your AI:**
   - **ChatGPT** (recommended): TellPC downloads OpenAI's official connector
     once (about 170 MB), and the user signs in with their own ChatGPT account.
     Requests count toward their plan. They can pick a model or leave it on
     Automatic.
   - **Local (Ollama):** free and private, but slow on laptops without a
     graphics card. "Save and test" actually loads the model to prove it works.
   - **Your own server:** any OpenAI-compatible server (LM Studio and similar).
4. TellPC then lives in the tray, can start with Windows, and **updates itself**
   from GitHub Releases. The AI can be changed any time in the **AI model** tab.

### B. Pairing a phone

1. The PC shows a **QR code**. It contains the PC's ID, its public key and a
   one-time secret, valid for 10 minutes and usable once.
2. The phone scans it, either with the camera app or the **built-in scanner**
   ("Add a PC").
3. The phone and PC agree on a shared secret key (see section 5). The relay
   never sees that key.
4. The **PC shows "Allow this phone?"** and someone at the PC clicks Allow. A
   stranger can't pair without physical access to the PC.
5. One phone can control several PCs, and one PC can have several phones.

### C. A request: "Find the March invoice and email it to Sam"

1. **Phone:** the user holds the mic. The phone's own speech recognition turns
   speech into text, and only the text is sent, encrypted.
2. **Relay:** passes the sealed message to the PC.
3. **PC:** the desktop app hands the request to the **Opensky agent**, which
   works in a loop:
   - take a screenshot → send it with the request to the AI → the AI answers
     with steps (open app, click here, type this) → TellPC carries them out →
     new screenshot → repeat.
   - The **TellPC pointer** replaces the cursor and shows what's happening:
     thinking, moving, clicking, typing, waiting.
   - Every step shows up live in the phone's chat.
4. **Approval:** before a risky step (send, pay, delete, run a command, agree to
   terms), the phone shows **"Allow this on your PC?"**, with what it's about to
   do. Nothing happens until the user taps Allow. Silence, timeouts and lost
   connections never count as yes.
5. **Done:** the AI's answer and a screenshot come back to the phone.

### D. Safety stops at the PC

- Moving the mouse or typing at the PC **pauses the agent instantly** ("You
  took control").
- A banner with **Stop** shows while it works, and the tray has a kill switch.
- Typing is locked to the window that was focused when the step was planned.

### E. Updates and releases

1. A maintainer commits, pushes, and pushes a tag like `v0.2.7`.
2. **GitHub Actions** (`.github/workflows/release.yml`) builds the installer and
   publishes the GitHub Release ("TellPC v0.2.7"), with `latest.yml` listing the
   newest version.
3. Every installed TellPC checks that file and **updates itself**.
4. Website and phone app changes go live separately with `npm run deploy:relay`
   (a Cloudflare deploy). No release is needed for those.

---

## 4. Files map

| Path | What's there |
| --- | --- |
| `bridge/main.mjs` | The desktop app's brain: window, tray, settings, pairing, running requests, updates |
| `bridge/agent.mjs` | Connects TellPC to Opensky: chooses the AI, decides what needs approval, opens apps |
| `bridge/opensky.mjs` | The glue to Opensky's internals, widening what it allows (any app, any key) |
| `bridge/apps.mjs` | Finds any app in the Start menu by name ("powershell" → Windows PowerShell) |
| `bridge/ai.mjs` | AI setup: ChatGPT connector, sign-in, model lists, connection tests |
| `bridge/screen.mjs`, `bridge/windows.mjs` | Screenshots and Windows-specific details (focused window, cursors) |
| `bridge/pointer.mjs`, `bridge/ui/pointer.*` | The animated TellPC pointer |
| `bridge/store.mjs` | Saved settings, encrypted keys, activity log |
| `bridge/ui/` | The desktop window's screens (setup wizard, dashboard) |
| `web/` | The phone app: chat, voice, scanner, approvals, settings |
| `shared/` | Encryption and pairing code used by both phone and PC |
| `cloudflare/worker.mjs` | The relay, website and phone app as they run on Cloudflare (`wrangler.toml`) |
| `cloudflare/forwarder.mjs` | The old `tellpc.shifatdev.workers.dev` address: redirects pages and passes relay connections to `tellpc.seltiv.com` (`wrangler.forwarder.toml`) |
| `relay/server.mjs` | The same relay as a plain Node server, for local testing or self-hosting |
| `site/` | The landing page |
| `brand/` | Logo, icons, README header, pointer image |
| `media/` | Demo animation, recorders, videos and GIFs |
| `test/` | Automated tests, including contract tests that catch Opensky changes |
| `scripts/` | Build and setup helpers (Opensky download, CSS build, site bundle) |
| `opensky.lock.json` | Pins the exact Opensky version TellPC is built for |
| `electron-builder.yml` | How the Windows installer is built |
| `wrangler.toml` | How the Cloudflare Worker is deployed |
| `README.md`, `SECURITY.md`, `.github/ISSUE_TEMPLATE/` | Public docs, security policy, bug and idea forms |

---

## 5. Security and privacy, in plain words

- **End-to-end encryption:** each phone–PC pair has its own key (P-256 key
  exchange, HKDF and AES-256-GCM, standard and well tested). The relay only sees
  sealed messages, plus which device sends to which.
- **No replay or tampering:** every message is numbered and tied to its sender
  and receiver, so an old message can't be re-sent and a message can't be
  redirected.
- **Pairing needs two things:** the one-time QR secret and a click at the PC.
- **Keys on disk:** encrypted with Windows' built-in protection (DPAPI) on the
  PC, and locked inside the browser on the phone.
- **Screenshots:** with ChatGPT they go to OpenAI, because that's how the AI
  sees. With a local model they never leave the PC. Screenshots sent back to
  your own phone go through the relay encrypted.

The full threat model is in [SECURITY.md](../SECURITY.md).

---

## 6. Outside services and costs

| Service | Used for | Cost today |
| --- | --- | --- |
| **GitHub** | Code, releases, auto-updates, build pipeline | Free |
| **Cloudflare Workers** | Relay, website and phone app at `tellpc.seltiv.com`, in the Seltiv Cloudflare account | Free (100,000 relay requests a day; static files unlimited) |
| **OpenAI (ChatGPT)** | The AI, through the **user's own** ChatGPT account | $0 to the project |
| **Ollama** | Optional local AI on the user's PC | Free |

TellPC currently costs nothing to run. The first likely costs are Cloudflare Workers Paid ($5 a month) if it outgrows the
free tier, and code signing later (free options exist for open source).

---

## 7. Risks to watch

1. **Opensky dependency:** TellPC uses Opensky's internal code, so a new Opensky
   version could break it. The version is pinned and contract tests flag
   changes; upgrading is a deliberate task.
2. **Unsigned installer:** the Windows warning scares some users away. Code
   signing fixes it.
3. **Reliability of AI agents:** they sometimes misclick or misunderstand, and
   local models are slow. The approval step limits the damage; the beta label
   sets expectations.
4. **Domain changes:** the phone app is tied to its web address, so moving it
   forces everyone to re-pair. TellPC moved once, to `tellpc.seltiv.com`, before
   the public launch; the old address forwards to it.
5. **Platforms:** Windows has an installer and every feature. Linux (GNOME on
   Wayland, X11, Hyprland) runs from source, without the Windows-only extras
   (TellPC pointer, opening any Start menu app, winget, auto-update, start at
   login). macOS isn't supported yet.
6. **ChatGPT access:** it relies on OpenAI's official connector. If OpenAI
   changes it, the local and custom-server options remain.

---

## 8. Roadmap

- **Now:** public beta at `tellpc.seltiv.com`, feedback from first users.
- **Next:** code signing, Claude as an AI choice, a live screen view on the phone.
- **Later:** macOS, scheduled or repeated tasks, more voice languages.
