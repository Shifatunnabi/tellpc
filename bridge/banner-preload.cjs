// The banner may only show text and ask to stop. Nothing else crosses over.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("tellpc", {
  stop: () => ipcRenderer.send("tellpc:banner-stop"),
  onText: (callback) => ipcRenderer.on("tellpc:text", (_event, text) => callback(String(text))),
});
