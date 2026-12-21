// While the agent works, TellPC's own animated pointer (bridge/ui/pointer.html,
// designed with Codex) shows where it is working, and the system pointer is
// hidden so only one shows. The pointer glides to each target the agent acts
// on (goTo), and follows the real cursor whenever that moves (Opensky moves
// it for clicks). The window ignores the mouse, never takes focus, and is
// kept out of screenshots so the AI never sees it.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, screen as displays } from "electron";
import * as win from "./windows.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SIZE = 64; // window size; the hotspot sits 8 px in from the top-left
const INSET = 8;
const EASE = 0.22; // share of the remaining distance covered each frame

export function createPointer() {
  let window = null;
  let timer = null;
  let phase = "idle";
  let held = "idle"; // the agent's phase, shown whenever the pointer is still
  let real = null; // last real cursor position (physical px)
  let target = null; // where the pointer is heading (physical px)
  let pos = null; // where it is drawn now (physical px)

  function setPhase(next) {
    if (next === phase) return;
    phase = next;
    window?.webContents.send("tellpc:phase", next);
  }

  function tick() {
    let p;
    try {
      p = win.cursor();
    } catch {
      return;
    }
    // The real cursor moved (a click, or someone at the PC): follow it.
    if (!real || Math.abs(p.x - real.x) > 1 || Math.abs(p.y - real.y) > 1) target = p;
    real = p;
    target ??= p;
    pos ??= { ...target };
    const dx = target.x - pos.x;
    const dy = target.y - pos.y;
    const far = Math.hypot(dx, dy) > 3;
    if (far) {
      pos.x += dx * EASE;
      pos.y += dy * EASE;
    } else pos = { ...target };
    setPhase(far && held !== "waiting" ? "moving" : held);
    const dip = process.platform === "win32" ? displays.screenToDipPoint({ x: Math.round(pos.x), y: Math.round(pos.y) }) : pos;
    window.setPosition(Math.round(dip.x) - INSET, Math.round(dip.y) - INSET, false);
  }

  return {
    get active() {
      return !!window;
    },
    start() {
      if (window) return;
      window = new BrowserWindow({
        width: SIZE,
        height: SIZE,
        frame: false,
        transparent: true,
        resizable: false,
        movable: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        alwaysOnTop: true,
        show: false,
        webPreferences: {
          preload: path.join(here, "pointer-preload.cjs"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      window.setAlwaysOnTop(true, "screen-saver");
      window.setIgnoreMouseEvents(true);
      window.setContentProtection(true);
      window.loadFile(path.join(here, "ui", "pointer.html"));
      window.webContents.once("did-finish-load", () => {
        if (!window) return;
        window.webContents.send("tellpc:phase", phase);
        tick();
        window.showInactive();
        win.hideSystemCursors();
      });
      timer = setInterval(() => window && tick(), 16);
    },
    // Glide to a point on the screen (physical pixels).
    goTo(point) {
      if (point && Number.isFinite(point.x) && Number.isFinite(point.y)) target = { x: point.x, y: point.y };
    },
    // idle, thinking, clicking, typing or waiting. "moving" shows by itself
    // while the pointer travels.
    phase(next) {
      held = next;
    },
    stop() {
      clearInterval(timer);
      timer = null;
      if (window && !window.isDestroyed()) window.destroy();
      window = null;
      real = target = pos = null;
      phase = held = "idle";
      win.restoreSystemCursors();
    },
  };
}
