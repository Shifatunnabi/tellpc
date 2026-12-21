// The only things the TellPC window can ask the main process to do. Each is
// a named request with checked arguments; the window gets no Node access.
const { contextBridge, ipcRenderer } = require("electron");

const call =
  (name) =>
  (...args) =>
    ipcRenderer.invoke("tellpc:" + name, ...args);

contextBridge.exposeInMainWorld("tellpc", {
  state: call("state"),
  open: call("open"),
  finishSetup: call("finishSetup"),
  chooseAI: call("chooseAI"),
  testAI: call("testAI"),
  ollamaModels: call("ollamaModels"),
  chatgptModels: call("chatgptModels"),
  customModels: call("customModels"),
  installChatGPT: call("installChatGPT"),
  signInChatGPT: call("signInChatGPT"),
  refreshChatGPT: call("refreshChatGPT"),
  startPairing: call("startPairing"),
  cancelPairing: call("cancelPairing"),
  decidePairing: call("decidePairing"),
  removePhone: call("removePhone"),
  renamePhone: call("renamePhone"),
  stop: call("stop"),
  activity: call("activity"),
  setSetting: call("setSetting"),
  openLogFolder: call("openLogFolder"),
  installUpdate: call("installUpdate"),
  onState: (fn) => ipcRenderer.on("tellpc:state", (_e, state) => fn(state)),
  onView: (fn) => ipcRenderer.on("tellpc:view", (_e, view) => fn(String(view))),
});
