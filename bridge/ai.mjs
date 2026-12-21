// TellPC's own AI setup, without the Opensky app.
//
//   chatgpt  OpenAI's Codex connector, installed by TellPC into its own folder
//            with Opensky's checksum-verified installer, signed in through
//            OpenAI's sign-in page. Requests count toward the ChatGPT plan.
//   ollama   A local Ollama server; installed models are listed.
//   custom   Any OpenAI-compatible server (LM Studio, vLLM...), with an
//            optional key that is stored encrypted and never leaves this PC.
import fs from "node:fs";
import path from "node:path";
import { shell } from "electron";
import * as opensky from "./opensky.mjs";

export const AI = {
  chatgpt: { label: "ChatGPT", detail: "Your ChatGPT plan" },
  ollama: { label: "Local (Ollama)", detail: "Free and private, on this PC" },
  custom: { label: "Your own server", detail: "Any OpenAI-compatible server" },
};

const OLLAMA = "http://127.0.0.1:11434";

export function createAI({ userData, appData }) {
  const connector = opensky.connector();
  const { Server } = opensky.codex();
  const own = path.join(userData, "connector");
  const openskyApp = path.join(appData, "Opensky", "connector");

  // TellPC's own connector first. If it isn't installed yet but the Opensky
  // app's is, borrow that one (read only; TellPC never installs into it).
  function useBestFolder() {
    connector.useConnectorFolder(own);
    if (connector.connectorPath()) return own;
    connector.useConnectorFolder(openskyApp);
    if (connector.connectorPath()) return openskyApp;
    connector.useConnectorFolder(own);
    return null;
  }

  async function withServer(fn) {
    const server = new Server();
    try {
      return await fn(server);
    } finally {
      server.close();
    }
  }

  return {
    // Is ChatGPT ready to use: connector installed and signed in?
    async chatgptStatus() {
      if (!useBestFolder()) return { installed: false, signedIn: false };
      try {
        const signedIn = await withServer((s) => s.account());
        return { installed: true, signedIn };
      } catch (e) {
        return { installed: true, signedIn: false, error: e?.error?.message || e.message };
      }
    },

    // The ChatGPT models this account can use that can see the screen, in
    // Opensky's order (its default first). [{ id, name }]
    async chatgptModels() {
      if (!useBestFolder()) return [];
      return withServer(async (server) => {
        if (!(await server.account())) return [];
        const { data } = await server.request("model/list");
        const names = new Map((Array.isArray(data) ? data : []).map((m) => [m?.model, m?.displayName || m?.display_name]));
        return opensky
          .providers()
          .codexModels(data)
          .map((m) => ({ id: m.id, name: typeof names.get(m.id) === "string" ? names.get(m.id) : m.id }));
      });
    },

    // Downloads OpenAI's connector (about 170 MB) into TellPC's folder.
    async installChatGPT(onProgress, signal) {
      fs.mkdirSync(own, { recursive: true });
      connector.useConnectorFolder(own);
      if (connector.connectorPath()) return;
      await connector.installConnector({
        signal,
        progress: (have, size) => onProgress?.(size ? have / size : 0),
      });
    },

    // Opens OpenAI's sign-in page and waits until it's done.
    async signInChatGPT() {
      if (!useBestFolder()) throw Error("Install the ChatGPT connector first.");
      return withServer(async (server) => {
        if (await server.account()) return true;
        const { authUrl, loginId } = await server.request("account/login/start", { type: "chatgpt" });
        if (new URL(authUrl).origin !== "https://auth.openai.com") throw Error("Unexpected sign-in location.");
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error("Sign-in timed out. Try again.")), 180_000);
          server.onError = (message) => {
            clearTimeout(timer);
            reject(Error(message));
          };
          server.onEvent = ({ method, params }) => {
            if (method !== "account/login/completed" || params.loginId !== loginId) return;
            clearTimeout(timer);
            if (params.success) resolve();
            else reject(Error("Sign-in was cancelled."));
          };
          shell.openExternal(authUrl).catch((e) => {
            clearTimeout(timer);
            reject(e);
          });
        });
        return true;
      });
    },

    // Points Opensky at the connector the bridge should use.
    prepareChatGPT() {
      if (!useBestFolder()) throw Error("ChatGPT isn't set up yet. Open TellPC and choose ChatGPT.");
    },

    async ollamaModels() {
      const res = await fetch(OLLAMA + "/api/tags", { signal: AbortSignal.timeout(3000) });
      if (!res.ok) throw Error("Ollama answered " + res.status);
      const { models = [] } = await res.json();
      return models.map((m) => m.name).filter(Boolean);
    },

    async customModels(baseUrl, key) {
      const url = new URL(baseUrl.replace(/\/+$/, "") + "/models");
      if (!/^https?:$/.test(url.protocol)) throw Error("Use an http or https address.");
      const res = await fetch(url, {
        headers: key ? { Authorization: "Bearer " + key } : {},
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (!res.ok) throw Error("The server answered " + res.status);
      const body = await res.json();
      return (body.data || []).map((m) => m.id).filter(Boolean);
    },

    // A quick check that the chosen AI can be reached. It doesn't send a screenshot.
    async test(settings, key) {
      if (settings.provider === "chatgpt") {
        const s = await this.chatgptStatus();
        if (!s.installed) return { ok: false, message: "The ChatGPT connector isn't installed." };
        if (!s.signedIn) return { ok: false, message: "Not signed in to ChatGPT." };
        return { ok: true, message: "Signed in to ChatGPT." };
      }
      try {
        if (settings.provider === "ollama") {
          const models = await this.ollamaModels();
          if (!models.length) return { ok: false, message: "Ollama is running, but no models are installed." };
          if (settings.model && !models.includes(settings.model))
            return { ok: false, message: `Ollama doesn't have ${settings.model}. Pull it, or pick another model.` };
          // Load the model and ask for one word: a listed model can still fail
          // to run (a broken Ollama install, or not enough memory).
          const model = settings.model || models[0];
          const res = await fetch(OLLAMA + "/api/generate", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ model, prompt: "Say OK.", stream: false, options: { num_predict: 2 } }),
            signal: AbortSignal.timeout(180000),
          });
          if (!res.ok) {
            const detail = String((await res.json().catch(() => ({}))).error || res.status).slice(0, 200);
            return { ok: false, message: `Ollama couldn't run ${model}: ${detail}. Try reinstalling Ollama, or close other apps to free memory.` };
          }
          return { ok: true, message: `Ollama is ready (${model}).` };
        }
        if (settings.provider === "custom") {
          const models = await this.customModels(settings.customUrl || "", key);
          if (settings.model && models.length && !models.includes(settings.model))
            return { ok: false, message: `The server doesn't list ${settings.model}.` };
          return { ok: true, message: "The server answered." };
        }
      } catch (e) {
        const offline = /fetch failed|ECONNREFUSED|timed? ?out|abort/i.test(e.message + (e.cause?.code || ""));
        return {
          ok: false,
          message: offline
            ? settings.provider === "ollama"
              ? "Ollama isn't running. Start it, or install it from ollama.com."
              : "Couldn't reach that server."
            : e.message,
        };
      }
      return { ok: false, message: "Choose an AI first." };
    },
  };
}
