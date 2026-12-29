"use strict";

const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, ...args) => {
    try {
      callback(...args);
    } catch (err) {
      console.error(`[mashforge] ${channel} listener failed:`, err);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

contextBridge.exposeInMainWorld("mashforge", {
  platform: process.platform,
  isElectron: true,
  minimize: () => ipcRenderer.send("window:minimize"),
  maximize: () => ipcRenderer.send("window:maximize"),
  close: () => ipcRenderer.send("window:close"),
  isMaximized: () =>
    ipcRenderer
      .invoke("window:isMaximized")
      .then((value) => Boolean(value))
      .catch(() => false),
  onMaximizeChange: (cb) => subscribe("window:maximized-changed", (state) => cb(Boolean(state))),
  openExternal: (url) => {
    if (typeof url === "string" && url.trim()) ipcRenderer.send("shell:openExternal", url.trim());
  },
  onDeepLink: (cb) => subscribe("deeplink", (route) => cb(String(route))),
  appVersion: process.env.npm_package_version || "1.5.1",
  isRemoteServer: process.env.MASHFORGE_REMOTE_MODE === "1",
});
