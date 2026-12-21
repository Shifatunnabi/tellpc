// Records one loop of the landing page's hero animation (phone + PC) into
// media/videos/tellpc-hero.gif, for the README. Needs the local relay
// running (npm run relay), headless Chrome and ffmpeg.
//   node media/record-hero.mjs [url]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const url = process.argv[2] || "http://localhost:8787/";
const FPS = 12;
const chrome = process.env.CHROME || "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe";
const ffmpeg = process.env.FFMPEG || "ffmpeg";
const port = 9556;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "tellpc-hero-"));
const browser = spawn(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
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
const evaluate = async (expression) => (await call("Runtime.evaluate", { expression, returnByValue: true })).result.value;

await call("Emulation.setDeviceMetricsOverride", { width: 1600, height: 820, deviceScaleFactor: 1, mobile: false });
await call("Page.navigate", { url });
await sleep(2500);
// The hero's looping timeline, and the area the phone and PC cover.
const info = await evaluate(`(() => {
  const tl = gsap.globalTimeline.getChildren(true, false, true).find((t) => t.repeat && t.repeat() === -1);
  window.__heroTl = tl;
  const a = document.getElementById("phone").getBoundingClientRect(), b = document.getElementById("pc").getBoundingClientRect();
  const pad = 28;
  return { start: tl.startTime(), length: tl.duration() + tl.repeatDelay(),
    clip: { x: Math.min(a.left, b.left) - pad, y: Math.min(a.top, b.top) - pad, width: Math.max(a.right, b.right) - Math.min(a.left, b.left) + pad * 2, height: Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top) + pad * 2, scale: 1 } };
})()`);

const out = path.join(here, "videos", "tellpc-hero.gif");
const enc = spawn(ffmpeg, ["-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
  "-vf", "scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle",
  "-loop", "0", out], { stdio: ["pipe", "inherit", "inherit"] });
const frames = Math.round(info.length * FPS);
for (let f = 0; f < frames; f++) {
  await evaluate(`gsap.globalTimeline.time(${info.start + 0.05 + f / FPS}, false); gsap.ticker.tick(); 0`);
  const { data } = await call("Page.captureScreenshot", { format: "png", clip: info.clip });
  if (!enc.stdin.write(Buffer.from(data, "base64"))) await new Promise((r) => enc.stdin.once("drain", r));
}
enc.stdin.end();
await new Promise((r) => enc.on("close", r));
console.log("saved", path.relative(process.cwd(), out), `(${frames} frames)`);
ws.close();
browser.kill();
