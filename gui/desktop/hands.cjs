const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("hands", {
  stop: () => ipcRenderer.send("hands-stop"),
  onTitle: (listener) => ipcRenderer.on("title", (_event, ...args) => listener(...args)),
});
