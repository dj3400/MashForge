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

let appConfig = { appVersion: "1.5.4", isRemoteServer: false };
try {
  const cfg = ipcRenderer.sendSync("app:config");
  if (cfg && typeof cfg === "object") {
    appConfig = {
      appVersion: typeof cfg.appVersion === "string" && cfg.appVersion ? cfg.appVersion : appConfig.appVersion,
      isRemoteServer: Boolean(cfg.isRemoteServer),
    };
  }
} catch {
  // fallback to defaults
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
    if (typeof url === "string" && url.trim()) {
      ipcRenderer.send("shell:openExternal", url.trim());
      return true;
    }
    return false;
  },
  onDeepLink: (cb) => subscribe("deeplink", (route) => cb(String(route))),
  readyForDeepLinks: () => ipcRenderer.send("deeplink:ready"),
  appVersion: appConfig.appVersion,
  isRemoteServer: appConfig.isRemoteServer,
});
