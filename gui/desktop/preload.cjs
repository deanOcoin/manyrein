// The few things the page may ask of the computer. The page itself has no
// access to files or programs.
const { contextBridge, ipcRenderer } = require("electron");

const hear = (channel) => (listener) => {
  const forward = (_event, ...args) => listener(...args);
  ipcRenderer.on(channel, forward);
  return () => ipcRenderer.off(channel, forward);
};

contextBridge.exposeInMainWorld("desktop", {
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke("pick-folder"),
  saveFile: (name, text) => ipcRenderer.invoke("save-file", name, text),
  openSetup: () => ipcRenderer.invoke("open-setup"),
  reveal: (path) => ipcRenderer.invoke("reveal", path),
  permissions: (ask) => ipcRenderer.invoke("permissions", ask),
  setTheme: (theme) => ipcRenderer.send("theme", theme),
  setBusy: (state) => ipcRenderer.send("busy", state),
  placeBrowser: (bounds) => ipcRenderer.send("place-browser", bounds),
  onCommand: hear("command"),
  onProgress: hear("progress"),
  ready: () => ipcRenderer.send("ready"),
});
