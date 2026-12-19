# Security

TellPC lets a phone control a computer over the internet, so security problems matter a lot. Thank you for looking.

## Reporting a vulnerability

Please **don't open a public issue** for a security problem. Use GitHub's private vulnerability reporting (Security → Report a vulnerability) on this repository. Include what you did, what happened, and the version or commit.

## What TellPC protects

| Threat | Protection |
|---|---|
| Someone reads or changes messages | End-to-end encryption between each paired phone and PC (P-256 ECDH, HKDF-SHA-256, AES-256-GCM). The relay only routes sealed messages. |
| The relay redirects or replays messages | The sender and recipient are bound into every message, and every message carries a growing counter that the receiver checks, with a clock window of 5 minutes. |
| A stranger pairs a phone | Pairing needs a one-time secret from the PC's QR code (valid for 10 minutes, single use) **and** a click on Allow at the PC. |
| A device pretends to be another one | Devices sign a fresh challenge from the relay with their own key. A device's ID is the hash of its public key. |
| The agent does something costly | Steps that Opensky's rules say could pay, delete, send, run, record, move or agree wait for an explicit Allow on the phone that sent the request. Silence, timeouts and lost connections never approve. |
| The agent types into the wrong window | Typing is bound to the window that had focus when the step was planned, and is checked again before every key. |
| Someone at the PC needs to step in | A banner with Stop shows during a request; moving the mouse pauses the agent; the tray has a kill switch. |
| Keys are stolen from disk | The PC's private keys are encrypted with Windows DPAPI. The phone's keys are non-extractable in the browser. |

## Known limits

- **Screenshots go to your AI provider.** With ChatGPT, the agent's screenshots go from your PC to OpenAI. Use a local model to keep them on your computer. They never pass through the relay.
- **A paired phone is powerful.** Anyone holding your unlocked, paired phone can send requests. Remove a lost phone from the tray (**Paired phones → Remove**).
- **The phone app shares its browser origin.** If other sites run on the same address as the phone app, they could reach its stored keys. Serve TellPC from its own domain.
- **The PC must be unlocked** for the agent to work, which also means it's unlocked for anyone at the PC.
- TellPC hasn't had an outside security review yet.
