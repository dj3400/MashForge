"use strict";

const { app, BrowserWindow, Menu, dialog, ipcMain, session, shell } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const APP_NAME = "MashForge";
const APP_DATA_NAME = "MashForge";
const APP_ID = "com.mashforge.app";
const PROTOCOL = "mashforge";
const DEFAULT_DEV_URL = "http://127.0.0.1:5180";
const DEV_LOAD_RETRIES = 20;
const DEV_LOAD_RETRY_DELAY_MS = 500;
const DEEPLINK_FLUSH_DELAY_MS = 350;
const SERVER_CLOSE_TIMEOUT_MS = 4000;

const APP_ROOT = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, "..");

app.setName(APP_DATA_NAME);
const userDataOverride = (process.env.MASHFORGE_USER_DATA_DIR || "").trim();
try {
  app.setPath("userData", userDataOverride ? path.resolve(userDataOverride) : path.join(app.getPath("appData"), APP_DATA_NAME));
} catch (err) {
  console.error("[mashforge] Could not set userData path:", err);
}
if (process.platform === "win32") app.setAppUserModelId(APP_ID);

const isDev =
  process.env.MASHFORGE_DEV === "1" ||
  (!app.isPackaged && Boolean(process.env.MASHFORGE_DEV_URL || process.env.VITE_DEV_URL));
const devUrl = process.env.MASHFORGE_DEV_URL || process.env.VITE_DEV_URL || DEFAULT_DEV_URL;
const remoteServerUrl = (process.env.MASHFORGE_SERVER_URL || "").trim().replace(/\/+$/, "");
const discoveryUrl = (
  process.env.MASHFORGE_DISCOVERY_URL ||
  "https://raw.githubusercontent.com/dj3400/MashForge/main/public-server.json"
).trim();
const DEFAULT_SHARED_SERVER_URL = ""; // trycloudflare quick-tunnel hosts are ephemeral; never hard-code one as a fallback
const DEFAULT_LOCAL_SHARED_URL = "http://127.0.0.1:8787";
const DISCOVERY_TIMEOUT_MS = 4000;
const LOCAL_PROBE_TIMEOUT_MS = 1500;
const REMOTE_PROBE_TIMEOUT_MS = 4500;
const REMOTE_PROBE_DEADLINE_MS = 180000;

let mainWindow = null;
let serverHandle = null;
let activeServerUrl = null;
let isRemoteMode = false;
let isQuitting = false;
let rendererReady = false;
let deepLinkListenerReady = false;
let rendererLoadedAt = 0;
let devLoadRetries = 0;
let loadErrorDialogOpen = false;
let serverErrorDialogOpen = false;

const trustedOrigins = new Set();
const pendingDeepLinks = [];
let deepLinkFlushTimer = null;

function log(...args) {
  console.log("[mashforge]", ...args);
}

function logError(...args) {
  console.error("[mashforge]", ...args);
}

function originOf(urlString) {
  try {
    const origin = new URL(urlString).origin;
    return origin && origin !== "null" ? origin : null;
  } catch {
    return null;
  }
}

function addTrustedOrigin(urlString) {
  const origin = originOf(urlString);
  if (origin) trustedOrigins.add(origin);
}

function isTrustedOrigin(urlString) {
  const origin = originOf(urlString);
  return Boolean(origin && trustedOrigins.has(origin));
}

function isHttpUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function parseDeepLink(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim().replace(/^["']|["']$/g, "");
  if (!/^mashforge:\/\//i.test(trimmed)) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);
  let code = null;

  if (host === "j" || host === "join") {
    code = segments[0] || null;
  } else if (host === "" || host === "open") {
    const first = (segments[0] || "").toLowerCase();
    if (first === "j" || first === "join") code = segments[1] || null;
  }

  if (!code) return null;
  let decoded = code;
  try {
    decoded = decodeURIComponent(code);
  } catch {
    // keep raw code if malformed percent-encoding
  }
  return `/j/${encodeURIComponent(decoded)}${parsed.search || ""}`;
}

function extractDeepLinkFromArgv(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (typeof arg !== "string") continue;
    const candidate = arg.trim().replace(/^["']|["']$/g, "");
    if (!/^mashforge:\/\//i.test(candidate)) continue;
    const route = parseDeepLink(candidate);
    if (route) return route;
  }
  return null;
}

function flushDeepLinks() {
  deepLinkFlushTimer = null;
  if (!rendererReady && !deepLinkListenerReady) return;
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  while (pendingDeepLinks.length > 0) {
    const route = pendingDeepLinks.shift();
    win.webContents.send("deeplink", route);
  }
}

function queueDeepLink(route) {
  if (!route) return;
  pendingDeepLinks.push(route);
  if (deepLinkListenerReady) {
    flushDeepLinks();
    return;
  }
  if (!rendererReady) return;
  const elapsed = Date.now() - rendererLoadedAt;
  if (elapsed >= DEEPLINK_FLUSH_DELAY_MS) {
    if (!deepLinkFlushTimer) flushDeepLinks();
    return;
  }
  if (!deepLinkFlushTimer) {
    deepLinkFlushTimer = setTimeout(flushDeepLinks, DEEPLINK_FLUSH_DELAY_MS - elapsed);
  }
}

function handleDeepLinkUrl(rawUrl) {
  const route = parseDeepLink(rawUrl);
  if (!route) {
    log("Ignoring unrecognized deep link:", rawUrl);
    return false;
  }
  log("Deep link:", rawUrl, "->", route);
  queueDeepLink(route);
  focusMainWindow();
  return true;
}

function focusMainWindow() {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

function resolveIconPath() {
  const candidates = [
    path.join(APP_ROOT, "public", "media", "brand", "icon.png"),
    path.join(__dirname, "icon.png"),
    path.join(APP_ROOT, "electron", "icon.png"),
    path.join(APP_ROOT, "dist", "media", "brand", "icon.png"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore unreadable candidates
    }
  }
  return undefined;
}

function registerProtocolClient() {
  if (!app.isPackaged && process.env.MASHFORGE_REGISTER_PROTOCOL !== "1") {
    log("Skipping mashforge:// protocol registration in dev (set MASHFORGE_REGISTER_PROTOCOL=1 to enable)");
    return;
  }
  if (process.env.PORTABLE_EXECUTABLE_FILE || process.env.PORTABLE_EXECUTABLE_DIR) {
    log("Skipping mashforge:// protocol registration in portable mode (install the NSIS build to register the protocol)");
    return;
  }
  try {
    if (process.defaultApp || !app.isPackaged) {
      const entry = path.resolve(process.argv[1] || path.join(__dirname, "main.cjs"));
      app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [entry]);
    } else {
      app.setAsDefaultProtocolClient(PROTOCOL);
    }
  } catch (err) {
    logError("Failed to register mashforge:// protocol:", err);
  }
}

const ALLOWED_PERMISSIONS = new Set(["media", "microphone", "audioCapture", "speaker-selection", "clipboard-sanitized-write"]);

function permissionAllowedFor(permission, details) {
  if (!ALLOWED_PERMISSIONS.has(permission)) return false;
  if (permission === "media") {
    const mediaTypes = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : null;
    if (mediaTypes && mediaTypes.length > 0 && mediaTypes.some((t) => t !== "audio")) return false;
  }
  if (details && details.mediaType === "video") return false;
  return true;
}

function configureSessionPermissions() {
  const ses = session.defaultSession;

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const requestingUrl =
      (details && (details.requestingUrl || details.securityOrigin)) ||
      (webContents && !webContents.isDestroyed() && webContents.getURL()) ||
      "";
    const allowed = isTrustedOrigin(requestingUrl) && permissionAllowedFor(permission, details);
    if (!allowed) log("Denied permission request:", permission, "from", requestingUrl || "(unknown)");
    callback(allowed);
  });

  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const origin =
      requestingOrigin ||
      (details && (details.securityOrigin || details.requestingUrl)) ||
      (webContents && !webContents.isDestroyed() && webContents.getURL()) ||
      "";
    return isTrustedOrigin(origin) && permissionAllowedFor(permission, details);
  });
}

function openExternalSafe(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!isHttpUrl(trimmed)) {
    log("Blocked openExternal for non-http(s) URL:", trimmed);
    return false;
  }
  shell.openExternal(trimmed).catch((err) => logError("openExternal failed:", err));
  return true;
}

function senderWindow(event) {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return null;
  if (mainWindow && win !== mainWindow) return null;
  return win;
}

function registerIpc() {
  ipcMain.on("app:config", (event) => {
    event.returnValue = {
      appVersion: app.getVersion() || process.env.npm_package_version || "1.5.4",
      isRemoteServer: isRemoteMode,
    };
  });

  ipcMain.on("deeplink:ready", (event) => {
    if (!senderWindow(event)) return;
    deepLinkListenerReady = true;
    if (pendingDeepLinks.length > 0) flushDeepLinks();
  });

  ipcMain.on("window:minimize", (event) => {
    const win = senderWindow(event);
    if (win) win.minimize();
  });

  ipcMain.on("window:maximize", (event) => {
    const win = senderWindow(event);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  ipcMain.on("window:close", (event) => {
    const win = senderWindow(event);
    if (win) win.close();
  });

  ipcMain.handle("window:isMaximized", (event) => {
    const win = senderWindow(event);
    return win ? win.isMaximized() : false;
  });

  ipcMain.on("shell:openExternal", (event, rawUrl) => {
    if (!senderWindow(event)) return;
    openExternalSafe(rawUrl);
  });
}

function notifyMaximized(win) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send("window:maximized-changed", win.isMaximized());
}

async function switchToLocalFallback() {
  const result = await startBundledServer();
  if (result.error) {
    logError(result.error);
    dialog.showErrorBox("MashForge could not start offline", result.error);
    app.quit();
    return;
  }
  serverHandle = result.handle;
  activeServerUrl = result.url;
  isRemoteMode = false;
  process.env.MASHFORGE_REMOTE_MODE = "0";
  addTrustedOrigin(result.url);
  if (mainWindow && !mainWindow.isDestroyed()) {
    rendererReady = false;
    deepLinkListenerReady = false;
    mainWindow.loadURL(result.url).catch((err) => logError("Local fallback load failed:", err));
  } else {
    createMainWindow(result.url);
  }
}

async function promptUnreachableServer(url, detail) {
  if (serverErrorDialogOpen) return;
  serverErrorDialogOpen = true;
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (win && !win.isVisible()) win.show();
  const options = {
    type: "warning",
    title: APP_NAME,
    message: "Could not reach the shared MashForge server",
    detail: `${detail}\n\nURL: ${url || "(none discovered)"}\n\nThe shared server may be offline, or the host PC restarted its tunnel and published a new address. Click Retry to re-discover, or Start offline to use a local-only copy on this PC. Uploads to the shared server will not work until it is reachable again.`,
    buttons: ["Retry shared server", "Start offline (local only)", "Quit"],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  };
  let choice = 2;
  try {
    choice = win ? dialog.showMessageBoxSync(win, options) : dialog.showMessageBoxSync(options);
  } finally {
    serverErrorDialogOpen = false;
  }
  if (choice === 0) {
    devLoadRetries = 0;
    const discovered = await discoverRemoteServer();
    const nextUrl = discovered || url;
    activeServerUrl = nextUrl;
    isRemoteMode = Boolean(nextUrl && !isLoopbackUrl(nextUrl));
    process.env.MASHFORGE_REMOTE_MODE = isRemoteMode ? "1" : "0";
    addTrustedOrigin(nextUrl);
    if (win && !win.isDestroyed()) {
      rendererReady = false;
      deepLinkListenerReady = false;
      win.loadURL(nextUrl).catch((err) => logError("Retry load failed:", err));
    } else {
      createMainWindow(nextUrl);
    }
  } else if (choice === 1) {
    await switchToLocalFallback();
  } else {
    app.quit();
  }
}

function showLoadErrorDialog(url, errorCode, errorDescription) {
  if (loadErrorDialogOpen) return;
  loadErrorDialogOpen = true;
  void promptUnreachableServer(url, `${errorDescription || "Connection error"} (${errorCode})`).finally(() => {
    loadErrorDialogOpen = false;
  });
}

function attachWebContentsHandlers(win, targetUrl) {
  const wc = win.webContents;

  wc.setWindowOpenHandler(({ url }) => {
    if (/^mashforge:\/\//i.test(url)) {
      handleDeepLinkUrl(url);
    } else if (isHttpUrl(url)) {
      openExternalSafe(url);
    } else {
      log("Blocked window.open for URL:", url);
    }
    return { action: "deny" };
  });

  const blockUntrustedNavigation = (event, legacyUrl) => {
    const url = (event && typeof event.url === "string" && event.url) || legacyUrl || "";
    if (isTrustedOrigin(url)) return;
    event.preventDefault();
    if (/^mashforge:\/\//i.test(url)) {
      handleDeepLinkUrl(url);
    } else if (isHttpUrl(url)) {
      openExternalSafe(url);
    } else {
      log("Blocked navigation to untrusted URL:", url);
    }
  };

  wc.on("will-navigate", blockUntrustedNavigation);
  wc.on("will-redirect", blockUntrustedNavigation);

  wc.on("will-attach-webview", (event) => {
    event.preventDefault();
  });

  wc.on("did-start-navigation", (event, legacyUrl, legacyIsInPlace, legacyIsMainFrame) => {
    const isMainFrame =
      event && typeof event.isMainFrame === "boolean" ? event.isMainFrame : Boolean(legacyIsMainFrame);
    const isSameDocument =
      event && typeof event.isSameDocument === "boolean" ? event.isSameDocument : Boolean(legacyIsInPlace);
    if (isMainFrame && !isSameDocument) {
      rendererReady = false;
      deepLinkListenerReady = false;
      rendererLoadedAt = 0;
    }
  });

  wc.on("did-finish-load", () => {
    rendererReady = true;
    rendererLoadedAt = Date.now();
    devLoadRetries = 0;
    if (pendingDeepLinks.length > 0 && !deepLinkFlushTimer) {
      deepLinkFlushTimer = setTimeout(flushDeepLinks, DEEPLINK_FLUSH_DELAY_MS);
    }
  });

  // Guard against Cloudflare 530 / 502 / 503 HTML error pages trapping the frameless window with no close button
  wc.session.webRequest.onCompleted({ urls: ["http://*/*", "https://*/*"] }, (details) => {
    if (details.resourceType !== "mainFrame") return;
    if (details.webContentsId !== wc.id) return;
    if (details.statusCode >= 500) {
      logError(`Main frame returned HTTP ${details.statusCode} for ${details.url}`);
      void promptUnreachableServer(
        details.url || targetUrl,
        `The shared server returned HTTP ${details.statusCode} (the host tunnel may be offline or restarting).`,
      );
    }
  });

  wc.on("did-fail-load", (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame) return;
    if (errorCode === -3) return; // ERR_ABORTED (e.g. a superseded navigation)

    if (isDev && devLoadRetries < DEV_LOAD_RETRIES) {
      devLoadRetries += 1;
      log(`Dev server not ready at ${devUrl} (${errorDescription}); retry ${devLoadRetries}/${DEV_LOAD_RETRIES}`);
      setTimeout(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.loadURL(devUrl).catch(() => {});
        }
      }, DEV_LOAD_RETRY_DELAY_MS);
      return;
    }

    showLoadErrorDialog(validatedURL || targetUrl, errorCode, errorDescription);
  });

  wc.on("render-process-gone", (event, details) => {
    logError("Renderer process gone:", details);
    if (!details || details.reason === "clean-exit") return;
    if (isQuitting || !mainWindow || mainWindow.isDestroyed()) return;

    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: "error",
      title: APP_NAME,
      message: "The MashForge window stopped unexpectedly.",
      detail: `Reason: ${details.reason} (exit code ${details.exitCode})`,
      buttons: ["Reload", "Quit"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });

    if (choice === 0) {
      rendererReady = false;
      mainWindow.reload();
    } else {
      app.quit();
    }
  });

  wc.on("unresponsive", () => {
    logError("Renderer became unresponsive");
  });
}

function createMainWindow(targetUrl) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    focusMainWindow();
    return mainWindow;
  }

  rendererReady = false;
  devLoadRetries = 0;

  const icon = resolveIconPath();
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: "#080a0f",
    frame: false,
    show: false,
    title: APP_NAME,
    ...(icon ? { icon } : {}),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
    },
  });

  mainWindow = win;

  win.once("ready-to-show", () => {
    if (win.isDestroyed()) return;
    win.show();
    if (isDev && process.env.MASHFORGE_DEVTOOLS === "1") {
      win.webContents.openDevTools({ mode: "detach" });
    }
  });

  win.on("maximize", () => notifyMaximized(win));
  win.on("unmaximize", () => notifyMaximized(win));

  win.on("closed", () => {
    if (mainWindow !== win) return;
    mainWindow = null;
    rendererReady = false;
    if (deepLinkFlushTimer) {
      clearTimeout(deepLinkFlushTimer);
      deepLinkFlushTimer = null;
    }
  });

  attachWebContentsHandlers(win, targetUrl);

  log("Loading", targetUrl);
  win.loadURL(targetUrl).catch((err) => {
    logError("Initial loadURL rejected:", err && err.message ? err.message : err);
  });

  return win;
}

async function startBundledServer() {
  const serverEntry = path.join(APP_ROOT, "dist-server", "server.mjs");
  const staticDir = path.join(APP_ROOT, "dist");
  const indexHtml = path.join(staticDir, "index.html");

  if (!fs.existsSync(serverEntry)) {
    return {
      error: `The bundled backend was not found at:\n${serverEntry}\n\nBuild MashForge first with "npm run build" (or "npm run build:server") and try again.`,
    };
  }

  if (!fs.existsSync(indexHtml)) {
    return {
      error: `The renderer build was not found at:\n${indexHtml}\n\nBuild MashForge first with "npm run build" (or "npm run build:web") and try again.`,
    };
  }

  let mod;
  try {
    mod = await import(pathToFileURL(serverEntry).href);
  } catch (err) {
    return {
      error: `Failed to load the bundled backend:\n${serverEntry}\n\n${err && err.stack ? err.stack : String(err)}`,
    };
  }

  const startServer = mod && (mod.startServer || (mod.default && mod.default.startServer));
  if (typeof startServer !== "function") {
    return {
      error: `The bundled backend does not export startServer():\n${serverEntry}`,
    };
  }

  const dataDir = path.join(app.getPath("userData"), "data");
  try {
    fs.mkdirSync(dataDir, { recursive: true });
  } catch (err) {
    logError("Could not create data directory:", dataDir, err);
  }

  try {
    const host = process.env.MASHFORGE_HOST || "127.0.0.1";
    const handle = await startServer({ port: 0, host, dataDir, staticDir });
    const port = handle && typeof handle.port === "number" ? handle.port : 0;
    const boundHost = (handle && handle.host) || "127.0.0.1";
    const url = (handle && handle.url) || `http://${boundHost}:${port}`;
    return { handle, url, dataDir, staticDir };
  } catch (err) {
    return {
      error: `The bundled backend failed to start:\n\n${err && err.stack ? err.stack : String(err)}`,
    };
  }
}

function normalizeHttpUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return trimmed;
  } catch {
    return null;
  }
}

function isLoopbackUrl(raw) {
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

async function probeLocalServer(localUrl, expectedPublicUrl) {
  const normalized = normalizeHttpUrl(localUrl);
  if (!normalized) return null;
  try {
    const res = await fetch(`${normalized}/api/health`, { signal: AbortSignal.timeout(LOCAL_PROBE_TIMEOUT_MS) });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || data.ok !== true || typeof data.version !== "string") return null;
    if (expectedPublicUrl) {
      try {
        const netRes = await fetch(`${normalized}/api/network`, { signal: AbortSignal.timeout(LOCAL_PROBE_TIMEOUT_MS) });
        if (netRes.ok) {
          const net = await netRes.json();
          const localPub = normalizeHttpUrl(net && net.publicUrl);
          if (localPub && localPub !== expectedPublicUrl) {
            // A different local MashForge instance is running; do not hijack from the shared server unless it matches.
            return null;
          }
        }
      } catch {
        // ignore network check failure if health already passed
      }
    }
    return normalized;
  } catch {
    return null;
  }
}

async function probeRemoteHealthOnce(url) {
  const normalized = normalizeHttpUrl(url);
  if (!normalized) return false;
  try {
    const res = await fetch(`${normalized}/api/health`, { signal: AbortSignal.timeout(REMOTE_PROBE_TIMEOUT_MS) });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data && data.ok === true);
  } catch {
    return false;
  }
}

async function probeRemoteHealth(url) {
  // A freshly published tunnel hostname can take minutes to appear in DNS.
  // Retry until the deadline instead of falling back to local on first miss.
  const deadline = Date.now() + REMOTE_PROBE_DEADLINE_MS;
  for (;;) {
    const ok = await probeRemoteHealthOnce(url);
    if (ok) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function discoverRemoteServer() {
  if (process.env.MASHFORGE_LOCAL_ONLY === "1") return null;
  if (remoteServerUrl) return remoteServerUrl;
  if (isDev) return null;
  let discoveredRemote = null;
  let discoveredLocal = DEFAULT_LOCAL_SHARED_URL;
  try {
    const separator = discoveryUrl.includes("?") ? "&" : "?";
    const res = await fetch(`${discoveryUrl}${separator}t=${Date.now()}`, { signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS) });
    if (res.ok) {
      const data = await res.json();
      discoveredRemote = normalizeHttpUrl(data && data.url);
      discoveredLocal = normalizeHttpUrl(data && data.localUrl) || DEFAULT_LOCAL_SHARED_URL;
    } else {
      log(`Shared server discovery returned HTTP ${res.status}`);
    }
  } catch (err) {
    log("Shared server discovery unavailable:", err && err.message ? err.message : String(err));
  }
  const local = await probeLocalServer(discoveredLocal, discoveredRemote);
  if (local) {
    log(`Discovered local shared server: ${local}`);
    return local;
  }
  if (discoveredRemote) {
    const healthy = await probeRemoteHealth(discoveredRemote);
    if (healthy) {
      log(`Discovered shared server: ${discoveredRemote}`);
      return discoveredRemote;
    }
    logError(`Discovered shared server ${discoveredRemote} did not pass its health check; the host tunnel may be offline or restarting.`);
  }
  if (DEFAULT_SHARED_SERVER_URL) {
    const healthy = await probeRemoteHealth(DEFAULT_SHARED_SERVER_URL);
    if (healthy) return DEFAULT_SHARED_SERVER_URL;
  }
  log("No reachable shared server found via discovery; falling back to bundled local server.");
  return null;
}

async function onReady() {
  registerIpc();
  configureSessionPermissions();
  Menu.setApplicationMenu(null);

  let targetUrl;
  const effectiveRemoteUrl = await discoverRemoteServer();
  isRemoteMode = Boolean(effectiveRemoteUrl && !isLoopbackUrl(effectiveRemoteUrl));
  process.env.MASHFORGE_REMOTE_MODE = isRemoteMode ? "1" : "0";

  if (effectiveRemoteUrl) {
    try {
      const parsed = new URL(effectiveRemoteUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("URL must start with http:// or https://");
    } catch (err) {
      const message = `MASHFORGE_SERVER_URL is not a valid http(s) URL:\n${effectiveRemoteUrl}\n\n${err && err.message ? err.message : String(err)}`;
      logError(message);
      dialog.showErrorBox("MashForge could not start", message);
      app.quit();
      return;
    }
    targetUrl = effectiveRemoteUrl;
    activeServerUrl = effectiveRemoteUrl;
    addTrustedOrigin(targetUrl);
    log(`Remote server mode: loading ${targetUrl}`);
  } else if (isDev) {
    targetUrl = devUrl;
    addTrustedOrigin(devUrl);
    try {
      const parsed = new URL(devUrl);
      if (parsed.protocol === "http:") {
        const port = parsed.port || "80";
        trustedOrigins.add(`http://localhost:${port}`);
        trustedOrigins.add(`http://127.0.0.1:${port}`);
      }
    } catch {
      // devUrl validation is handled by loadURL / did-fail-load
    }
    log(`Dev mode: loading ${targetUrl}`);
  } else {
    const result = await startBundledServer();
    if (result.error) {
      logError(result.error);
      dialog.showErrorBox("MashForge could not start", result.error);
      app.quit();
      return;
    }
    serverHandle = result.handle;
    activeServerUrl = result.url;
    targetUrl = result.url;
    addTrustedOrigin(targetUrl);
    log(`Backend listening at ${targetUrl}`);
    log(`Data directory: ${result.dataDir}`);
    log(`Static directory: ${result.staticDir}`);
  }

  const initialDeepLink = extractDeepLinkFromArgv(process.argv);
  if (initialDeepLink) {
    log("Initial deep link:", initialDeepLink);
    queueDeepLink(initialDeepLink);
  }

  if (isRemoteMode) {
    const healthy = await probeRemoteHealth(targetUrl);
    if (!healthy) {
      logError(`Remote shared server health check failed for ${targetUrl}`);
      await promptUnreachableServer(
        targetUrl,
        "The shared MashForge server did not respond to its health check. Make sure the host PC is running the shared server.",
      );
      return;
    }
  }

  createMainWindow(targetUrl);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  registerProtocolClient();

  app.on("second-instance", (_event, argv) => {
    focusMainWindow();
    const route = extractDeepLinkFromArgv(argv);
    if (route) {
      log("Deep link from second instance:", route);
      queueDeepLink(route);
    }
  });

  app.on("open-url", (event, url) => {
    event.preventDefault();
    handleDeepLinkUrl(url);
  });

  app.whenReady().then(onReady).catch((err) => {
    logError("Fatal startup error:", err);
    dialog.showErrorBox("MashForge could not start", err && err.stack ? err.stack : String(err));
    app.quit();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length > 0) {
      focusMainWindow();
      return;
    }
    const targetUrl = isDev ? devUrl : activeServerUrl;
    if (targetUrl) createMainWindow(targetUrl);
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", (event) => {
    if (isQuitting || !serverHandle) return;
    event.preventDefault();
    isQuitting = true;

    const handle = serverHandle;
    serverHandle = null;
    log("Shutting down backend...");

    const closePromise = Promise.resolve()
      .then(() => (typeof handle.close === "function" ? handle.close() : undefined))
      .then(
        () => "closed",
        (err) => {
          logError("Error while closing backend:", err);
          return "error";
        }
      );

    const timeoutPromise = new Promise((resolve) => {
      setTimeout(() => resolve("timeout"), SERVER_CLOSE_TIMEOUT_MS);
    });

    Promise.race([closePromise, timeoutPromise]).then((outcome) => {
      log(outcome === "timeout" ? "Backend shutdown timed out; quitting anyway" : "Backend closed");
      app.quit();
    });
  });
}
