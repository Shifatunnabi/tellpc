// Records media/demo.html into MP4s, frame by frame, with headless Chrome and
// ffmpeg (both must be installed).
//   node media/render.mjs            all scenes
//   node media/render.mjs paint      one scene
// Output: media/videos/tellpc-<scene>.mp4 (1280x720, 30 fps).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const FPS = 30;
const LENGTHS = { paint: 15, email: 16, install: 16 };
const scenes = process.argv[2] ? [process.argv[2]] : Object.keys(LENGTHS);
const chrome = process.env.CHROME || "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe";
const ffmpeg = process.env.FFMPEG || "ffmpeg";
const out = path.join(here, "videos");
fs.mkdirSync(out, { recursive: true });

const port = 9555;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tellpc-render-"));
const browser = spawn(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--allow-file-access-from-files", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1280,720", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let page;
for (let i = 0; i < 50 && !page; i++) {
  await sleep(200);
  page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((t) => t.find((x) => x.type === "page")).catch(() => null);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let n = 0;
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++n;
    ws.addEventListener("message", function on(e) {
      const m = JSON.parse(e.data);
      if (m.id !== id) return;
      ws.removeEventListener("message", on);
      m.error ? reject(Error(m.error.message)) : resolve(m.result);
    });
    ws.send(JSON.stringify({ id, method, params }));
  });

await call("Emulation.setDeviceMetricsOverride", { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
for (const scene of scenes) {
  const url = pathToFileURL(path.join(here, "demo.html")).href + "?scene=" + scene;
  await call("Page.navigate", { url });
  await sleep(1500); // fonts and images
  const file = path.join(out, `tellpc-${scene}.mp4`);
  const enc = spawn(ffmpeg, ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-preset", "medium", "-movflags", "+faststart", file], { stdio: ["pipe", "inherit", "inherit"] });
  const frames = LENGTHS[scene] * FPS;
  for (let f = 0; f < frames; f++) {
    await call("Runtime.evaluate", { expression: `seek(${f / FPS})` });
    const { data } = await call("Page.captureScreenshot", { format: "jpeg", quality: 92 });
    if (!enc.stdin.write(Buffer.from(data, "base64"))) await new Promise((r) => enc.stdin.once("drain", r));
  }
  enc.stdin.end();
  await new Promise((r) => enc.on("close", r));
  console.log("saved", path.relative(process.cwd(), file));
}
ws.close();
browser.kill();
