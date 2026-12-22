// The screen Opensky's headless session sees.
//
// Opensky's own Windows capture runs a PowerShell script that Microsoft
// Defender blocks (saadkamal/opensky#458), and it can't read the focused
// window, so its CLI refuses to type. Here GDI copies the screen directly,
// which is fast enough that Opensky's frequent before/after checks of small
// patches cost a few milliseconds each, and user32 reports the focused window.
// Coordinates are physical pixels on the primary display, the same space
// Opensky's input driver uses.
import { linuxDesktop } from "./linux.mjs";
import { nativeImage } from "electron";
import * as opensky from "./opensky.mjs";
import * as win from "./windows.mjs";

const checkSignal = (signal) => {
  if (signal?.aborted) throw Error("Cancelled");
};

// How much of the screen around a click target the phone sees, in pixels.
const SNIPPET = { width: 420, height: 260 };

function picture(area) {
  const pixels = win.capturePixels(area);
  return nativeImage.createFromBitmap(pixels, { width: area.width, height: area.height });
}

export function createScreen() {
  const linux = process.platform === "linux"
    ? linuxDesktop(opensky.linuxDriver(), opensky.capture(), nativeImage)
    : null;
  if (!linux && process.platform !== "win32") throw Error("Unsupported desktop.");
  const { fit, region } = opensky.capture();

  const whole = (signal) => {
    checkSignal(signal);
    return linux ? linux.snapshot(signal) : picture(win.bounds());
  };

  // Opensky's CLI expects approvals to be typed in a terminal, so right after
  // one it asks which window answered. If that's the window the typing is for,
  // it stops, because the keys could reach the CLI's own input. Approvals here
  // come from the phone, which no keys on this PC can reach. markAnswered()
  // makes the next focus() report "phone" once, for exactly that check. Every
  // later check of the focused window reads the real one.
  let answered = null;

  return {
    markAnswered() {
      clearTimeout(answered);
      answered = setTimeout(() => (answered = null), 1000);
    },
    ...linux,
    bounds: linux?.bounds ?? (async () => win.bounds()),
    cursor: linux?.cursor ?? (async () => win.cursor()),
    async focus() {
      if (answered) {
        clearTimeout(answered);
        answered = null;
        return "phone";
      }
      return linux ? linux.focus() : win.focused();
    },
    // What the model and the phone see: the longest side at most 1440 px, as JPEG.
    async frame(signal) {
      const image = await whole(signal);
      const { width, height } = image.getSize();
      const small = image.resize({ ...fit(width, height), quality: "good" });
      return "data:image/jpeg;base64," + small.toJPEG(78).toString("base64");
    },
    // The picture the phone gets. Smaller than the model's: the Cloudflare
    // relay accepts messages up to 1 MiB, and base64 plus encryption make a
    // JPEG about 1.8 times bigger. Quality drops until it fits comfortably.
    async phoneFrame(signal) {
      const image = await whole(signal);
      const { width, height } = image.getSize();
      const scale = Math.min(1, 1280 / Math.max(width, height));
      const small = image.resize({
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
        quality: "good",
      });
      for (const quality of [72, 60, 48, 36]) {
        const jpeg = small.toJPEG(quality);
        if (jpeg.length <= 420 * 1024 || quality === 36) return "data:image/jpeg;base64," + jpeg.toString("base64");
      }
    },
    // Exact patches Opensky compares before and after an action, as PNG.
    // Only the patch is copied, not the whole screen.
    async crop(arg, signal) {
      const r = {};
      for (const k of ["x", "y", "w", "h"]) {
        r[k] = Number(arg?.[k]);
        if (!Number.isFinite(r[k])) throw Error("Invalid crop region.");
      }
      checkSignal(signal);
      if (linux) return linux.crop(r, signal);
      const b = win.bounds();
      const area = region(r, b.width, b.height);
      return "data:image/png;base64," + picture({ x: b.x + area.x, y: b.y + area.y, ...size(area) }).toPNG().toString("base64");
    },
    // Pictures of the area around each target, for the phone's approval card.
    // Points are on Opensky's 0–1000 grid. fx and fy say where the target sits
    // inside each picture, from 0 to 1.
    async snippets(points, signal) {
      checkSignal(signal);
      const image = linux && await whole(signal);
      const b = image ? image.getSize() : win.bounds();
      return points.map(({ x, y }) => {
        const px = Math.round((x / 1000) * b.width);
        const py = Math.round((y / 1000) * b.height);
        const w = Math.min(SNIPPET.width, b.width);
        const h = Math.min(SNIPPET.height, b.height);
        const left = Math.min(Math.max(0, px - Math.round(w / 2)), b.width - w);
        const top = Math.min(Math.max(0, py - Math.round(h / 2)), b.height - h);
        const part = image ? image.crop({ x: left, y: top, width: w, height: h }) : picture({ x: b.x + left, y: b.y + top, width: w, height: h });
        return {
          image: "data:image/jpeg;base64," + part.toJPEG(82).toString("base64"),
          fx: (px - left) / w,
          fy: (py - top) / h,
        };
      });
    },
  };
}

const size = ({ width, height }) => ({ width, height });
