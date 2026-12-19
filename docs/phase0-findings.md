# Phase 0 findings: can a remote bridge drive Opensky?

Tested 2026-12-18 on Windows 11 Home, Node 22.14, Opensky source at `4c1b65e` (v0.9.2), ChatGPT connection.

## Result: yes, without forking Opensky

| Question | Answer |
|---|---|
| Send requests from our own program | Yes. `createSession()` from `app/headless/cli.js` is exported. `session.run(text)` runs one request. |
| Read progress | Yes. Pass `emit(event)`. Events: `status`, `action` (planned steps), `mark`, `done`, `error`. |
| Answer approvals from the phone | Yes. Pass `approve(steps, signal)`. Resolve to allow, throw to refuse. `describe()` in `app/headless/approve.js` turns steps into readable text. The approval comes before any step of the batch runs. |
| Stop a request | `session.cancel()`. |
| Use the ChatGPT plan | Yes. Call `useConnectorFolder(%APPDATA%\Opensky\connector)` first. It reuses the desktop app's sign-in. |
| Built-in commands | Run locally without a model, for example `label Hello`. |

Probe: `(the Phase 0 probe script, since removed) "open Notepad and type hello"`. The model planned `open "notepad"` and `type "hello"`, our approver was asked and refused, and nothing ran.

## Two Windows gaps the bridge must fill (both in Opensky's headless code)

1. **Screen capture is blocked by Microsoft Defender.** `app/headless/capture.js` takes screenshots with an inline PowerShell script. Defender's AMSI scan rejects it as `ScriptContainedMaliciousContent`. Don't try to evade Defender. Supply our own `createScreen` instead.
2. **No focus check on Windows.** The Windows screen object has no `focus()`, so every request that types stops with "Can't check which window has focus". The probe supplies it with `GetForegroundWindow` through koffi.

Gap 1 is reported upstream as saadkamal/opensky#458. Gap 2 is a documented limitation, not a bug: `docs/cli.md` says the focused window "can't be read yet" on macOS and Windows, and that approvals never run on Windows because it has no `/dev/tty`. The bridge supplies both, `focus()` and `approve()`, itself.

## Decision for the bridge

Run the PC bridge as a small **Electron tray app**:

- `desktopCapturer` takes screenshots, the same way the Opensky desktop app does. This fixes gap 1, and later gives us the live screen through WebRTC.
- The tray can show the pairing QR code, a "Controlled remotely" banner and a kill switch.
- It passes `createScreen` (bounds, cursor, focus, frame, crop) and `approve` into `createSession`.

Opensky stays an unmodified dependency in `vendor/opensky` (pin it as a git submodule).
