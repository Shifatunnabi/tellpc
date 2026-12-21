// While the agent works, TellPC's own animated pointer (bridge/ui/pointer.html,
// designed with Codex) follows the real cursor, and the system pointer is
// hidden so only one shows. The pointer window ignores the mouse, never takes
// focus, and is kept out of screenshots so the AI never sees it.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BrowserWindow, screen as displays } from "electron";
import * as win from "./windows.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SIZE = 64; // window size; the hotspot sits 8 px in from the top-left
const INSET = 8;

export function createPointer() {
  let window = null;
  let timer = null;
  let phase = "idle";
  let held = "idle"; // the phase from the agent, while the pointer isn't moving
  let last = null;
  let still = 0;

  function setPhase(next) {
    if (next === phase) return;
    phase = next;
    window?.webContents.send("tellpc:phase", next);
  }

  function follow() {
    let p;
    try {
      p = win.cursor();
    } catch {
      return;
    }
    const moved = last && (Math.abs(p.x - last.x) > 1 || Math.abs(p.y - last.y) > 1);
    last = p;
    still = moved ? 0 : still + 1;
    setPhase(moved && held !== "waiting" ? "moving" : still > 6 ? held : phase);
    const dip = process.platform === "win32" ? displays.screenToDipPoint(p) : p;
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
        follow();
        window.showInactive();
        win.hideSystemCursors();
      });
      timer = setInterval(() => window && follow(), 16);
    },
    // idle, thinking, clicking, typing or waiting. "moving" is shown by itself
    // whenever the pointer travels.
    phase(next) {
      held = next;
      if (phase !== "moving") setPhase(next);
    },
    stop() {
      clearInterval(timer);
      timer = null;
      if (window && !window.isDestroyed()) window.destroy();
      window = null;
      last = null;
      phase = held = "idle";
      win.restoreSystemCursors();
    },
  };
}
