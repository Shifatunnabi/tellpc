// The pointer window only receives its phase. Nothing else crosses over.
const { contextBridge, ipcRenderer } = require("electron");
const PHASES = new Set(["idle", "thinking", "moving", "clicking", "typing", "waiting"]);
contextBridge.exposeInMainWorld("tellpcPointer", {
  onPhase: (fn) => ipcRenderer.on("tellpc:phase", (_e, phase) => PHASES.has(phase) && fn(phase)),
});
