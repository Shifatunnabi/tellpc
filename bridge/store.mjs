// What the bridge keeps on disk, in Electron's userData folder:
//   settings.json  relay address and AI choice (plain JSON, safe to edit)
//   identity.bin   this PC's private keys, encrypted with Electron safeStorage
//   phones.json    paired phones: ID, name and public key (no secrets)
//   log.jsonl      every remote request and what happened
//   secrets.bin    the custom AI server's key, encrypted with Electron safeStorage
import fs from "node:fs";
import path from "node:path";
import { safeStorage } from "electron";
import { createIdentity, exportIdentity, importIdentity } from "../shared/crypto.mjs";

// The public relay on Cloudflare (cloudflare/worker.mjs). To use your own
// relay instead, change both in the settings file.
export const DEFAULT_SETTINGS = {
  relayUrl: "wss://tellpc.seltiv.com/relay",
  publicUrl: "https://tellpc.seltiv.com",
  provider: "chatgpt",
  model: "",
  enabled: true,
  approvals: "matters",
  customUrl: "",
  setupDone: false,
  autoUpdate: true,
  showPointer: true,
};

// Earlier default addresses, replaced by the current ones on load.
const OLD_DEFAULTS = {
  relayUrl: "wss://tellpc.shifatdev.workers.dev/relay",
  publicUrl: "https://tellpc.shifatdev.workers.dev",
};

// Before the name TellPC, the bridge kept its files in %APPDATA%\OpenDesk
// (and earlier %APPDATA%\opendesk-bridge). Settings and the log move over
// once. Keys and pairings can't: Electron's encryption key belongs to the old
// folder, so the PC gets new keys and phones pair again.
const KEPT = ["settings.json", "log.jsonl"];
export function migrateFrom(oldDir, newDir) {
  if (path.resolve(oldDir) === path.resolve(newDir)) return;
  if (!fs.existsSync(path.join(oldDir, "settings.json"))) return;
  if (fs.existsSync(path.join(newDir, "settings.json"))) return;
  fs.mkdirSync(newDir, { recursive: true });
  for (const name of KEPT)
    if (fs.existsSync(path.join(oldDir, name))) fs.copyFileSync(path.join(oldDir, name), path.join(newDir, name));
}

export function createStore(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = (name) => path.join(dir, name);

  const readJson = (name, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(file(name), "utf8"));
    } catch {
      return fallback;
    }
  };
  const writeJson = (name, value) => {
    const target = file(name);
    fs.writeFileSync(target + ".tmp", JSON.stringify(value, null, 2));
    fs.renameSync(target + ".tmp", target);
  };

  return {
    dir,
    paths: { settings: file("settings.json"), log: file("log.jsonl") },

    settings() {
      const saved = readJson("settings.json", {});
      const merged = { ...DEFAULT_SETTINGS, ...saved };
      // TellPC moved from tellpc.shifatdev.workers.dev to tellpc.seltiv.com.
      // PCs still on the old default move over; a relay you set yourself stays.
      for (const [key, old] of Object.entries(OLD_DEFAULTS))
        if (merged[key] === old) merged[key] = DEFAULT_SETTINGS[key];
      if (JSON.stringify(saved) !== JSON.stringify(merged)) writeJson("settings.json", merged);
      return merged;
    },
    saveSettings(next) {
      writeJson("settings.json", next);
    },

    async identity() {
      const linux = process.platform === "linux";
      const available = await safeStorage.isAsyncEncryptionAvailable();
      if (!available || (linux && safeStorage.getSelectedStorageBackend() === "basic_text")) {
        if (linux) throw Error("Unlock Secret Service or KWallet to protect TellPC keys.");
        throw Error("Windows can't encrypt the PC's keys (DPAPI is unavailable).");
      }
      const target = file("identity.bin");
      if (fs.existsSync(target)) {
        try {
          const { result } = await safeStorage.decryptStringAsync(fs.readFileSync(target));
          return await importIdentity(JSON.parse(result));
        } catch (e) {
          throw Error("Couldn't read this PC's keys: " + e.message);
        }
      }
      const identity = await createIdentity(true);
      const json = JSON.stringify(await exportIdentity(identity));
      fs.writeFileSync(target, await safeStorage.encryptStringAsync(json));
      return importIdentity(JSON.parse(json));
    },

    phones() {
      const list = readJson("phones.json", []);
      return Array.isArray(list) ? list : [];
    },
    savePhones(list) {
      writeJson("phones.json", list);
    },

    // The custom server key. Never written to settings.json or the log.
    async secret() {
      try {
        const { result } = await safeStorage.decryptStringAsync(fs.readFileSync(file("secrets.bin")));
        return JSON.parse(result).customKey || "";
      } catch {
        return "";
      }
    },
    async saveSecret(customKey) {
      if (!customKey) return fs.rmSync(file("secrets.bin"), { force: true });
      fs.writeFileSync(file("secrets.bin"), await safeStorage.encryptStringAsync(JSON.stringify({ customKey })));
    },

    // The newest entries of the activity log, newest first.
    readLog(limit = 200) {
      try {
        const lines = fs.readFileSync(file("log.jsonl"), "utf8").trim().split("\n").slice(-limit);
        return lines
          .map((line) => {
            try {
              return JSON.parse(line);
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .reverse();
      } catch {
        return [];
      }
    },

    log(entry) {
      fs.appendFileSync(file("log.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
    },
  };
}
