// Any app in the Windows Start menu, by name. Opensky's "open" knows a fixed
// list of about fifteen apps; TellPC widens that to everything installed.
// Only apps Windows itself lists are ever launched (by their Start menu ID),
// never a path or command taken from the AI.
import { execFileSync, spawn } from "node:child_process";

const FRESH_FOR = 10 * 60 * 1000;
let cache = { at: 0, apps: [] };

const norm = (s) =>
  String(s)
    .toLowerCase()
    .replace(/^microsoft\s+/, "")
    .replace(/\.(exe|lnk|app)$/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Program names people (and models) use for apps listed under another name.
const ALIASES = {
  mspaint: "paint",
  "ms paint": "paint",
  cmd: "command prompt",
  "cmd exe": "command prompt",
  powershell: "windows powershell",
  pwsh: "powershell 7",
  "windows terminal": "terminal",
  wt: "terminal",
  explorer: "file explorer",
  "windows explorer": "file explorer",
  winword: "word",
  "ms word": "word",
  "ms excel": "excel",
  powerpnt: "powerpoint",
  "ms powerpoint": "powerpoint",
  calc: "calculator",
  control: "control panel",
  taskmgr: "task manager",
  "app store": "store",
  "windows store": "store",
  snip: "snipping tool",
  "snipping": "snipping tool",
};

function startApps(fresh = false) {
  if (!fresh && Date.now() - cache.at < FRESH_FOR && cache.apps.length) return cache.apps;
  try {
    const out = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", "Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress"],
      { encoding: "utf8", timeout: 15000, windowsHide: true },
    );
    const list = JSON.parse(out || "[]");
    cache = {
      at: Date.now(),
      apps: (Array.isArray(list) ? list : [list])
        .filter((a) => a?.Name && a?.AppID)
        .map((a) => ({ name: a.Name, id: a.AppID, key: norm(a.Name) })),
    };
  } catch {
    cache = { at: Date.now(), apps: [] };
  }
  return cache.apps;
}

// The best Start menu match for a spoken or typed app name, or null. Among
// equally good matches the shortest name wins ("powershell" is Windows
// PowerShell, not "Developer PowerShell for VS 2019").
export function findApp(name) {
  let want = norm(name);
  if (!want || want.length < 2) return null;
  want = ALIASES[want] || want;
  const best = (apps) => {
    const tiers = [
      (a) => a.key === want,
      (a) => a.key.startsWith(want + " "),
      (a) => a.key.startsWith(want),
      (a) => a.key.split(" ").includes(want),
      (a) => want.length >= 4 && a.key.includes(want),
    ];
    for (const test of tiers) {
      const found = apps.filter(test).sort((a, b) => a.key.length - b.key.length)[0];
      if (found) return found;
    }
    return null;
  };
  // Not found: the app may have just been installed, so read the list again.
  return best(startApps()) || (Date.now() - cache.at > 5000 ? best(startApps(true)) : null);
}

// Warm the list in the background so the first request isn't slowed down.
export function preloadApps() {
  setTimeout(() => startApps(), 2000).unref?.();
}

export function openApp(name) {
  const app = findApp(name);
  if (!app) return Promise.reject(Error(`Couldn't find an app called "${name}" in the Start menu.`));
  return new Promise((resolve, reject) => {
    const child = spawn("explorer.exe", ["shell:AppsFolder\\" + app.id], { detached: true, stdio: "ignore" });
    child.once("error", () => reject(Error("Could not open " + app.name + ".")));
    child.once("spawn", () => {
      child.unref();
      resolve(app.name);
    });
  });
}
