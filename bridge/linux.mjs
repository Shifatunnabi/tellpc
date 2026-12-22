// Use one Opensky driver for both halves of a GNOME remote desktop session.
// The CLI's default capture assumes X11 or Hyprland, even on GNOME Wayland.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const helper = fileURLToPath(new URL("./focus.py", import.meta.url));

async function activeWindow() {
  try {
    const { stdout } = await run("/usr/bin/python3", ["-I", helper], { timeout: 2000 });
    return stdout.trim() || null;
  } catch {
    return null; // Opensky refuses model keystrokes without a known window.
  }
}

export function linuxDesktop(driver, capture, nativeImage, focus = activeWindow) {
  if (!driver.gnome) {
    const screen = capture.createScreen();
    return {
      driver,
      ...screen,
      async snapshot(signal) {
        const image = nativeImage.createFromDataURL(await screen.frame(signal));
        if (image.isEmpty()) throw Error("Empty Linux screenshot.");
        return image;
      },
    };
  }

  // Keep GNOME's optional restore token in memory across idle disconnects.
  // Drop it on Stop, disable, portal revocation or exit.
  let token = null;
  driver.portal.token = {
    load: () => token,
    save: (value) => { token = value; },
  };

  async function snapshot(signal) {
    signal?.throwIfAborted();
    await driver.open();
    signal?.throwIfAborted();
    const { image, width, height } = await driver.screenshot();
    signal?.throwIfAborted();
    return nativeImage.createFromBitmap(image, { width, height });
  }

  return {
    driver,
    snapshot,
    focus,
    async bounds() {
      await driver.open();
      const { x, y, width, height } = await driver.monitor();
      return { x, y, width, height };
    },
    async cursor() {
      await driver.open();
      return driver.cursor();
    },
    async crop(rect, signal) {
      const image = await snapshot(signal);
      // PipeWire frames may have a different scale from logical input.
      const { width, height } = image.getSize();
      const area = capture.region(rect, width, height);
      return "data:image/png;base64," + image.crop(area).toPNG().toString("base64");
    },
    close() {
      token = null;
      driver.close();
    },
  };
}
