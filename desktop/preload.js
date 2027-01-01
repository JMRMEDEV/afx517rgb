// Exposes a small, fixed API to the page. The page gets no Node or Electron
// access beyond these calls.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("tufrgbDesktop", {
  startup: {
    get: () => ipcRenderer.invoke("startup:get"),
    set: (enabled) => ipcRenderer.invoke("startup:set", Boolean(enabled)),
  },
});
