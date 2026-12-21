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

function startApps() {
  if (Date.now() - cache.at < FRESH_FOR && cache.apps.length) return cache.apps;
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

// The best Start menu match for a spoken or typed app name, or null.
export function findApp(name) {
  const want = norm(name);
  if (!want || want.length < 2) return null;
  const apps = startApps();
  return (
    apps.find((a) => a.key === want) ||
    apps.find((a) => a.key.startsWith(want + " ") || a.key.startsWith(want)) ||
    apps.find((a) => a.key.split(" ").includes(want)) ||
    (want.length >= 4 ? apps.find((a) => a.key.includes(want)) : null) ||
    null
  );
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
