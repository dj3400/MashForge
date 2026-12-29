# MashForge Electron shell

Desktop shell for MashForge. It wraps the React renderer (`dist/`) and the bundled Node/Express + `ws` backend (`dist-server/server.mjs`) in a frameless `BrowserWindow` with custom window controls, `mashforge://` deep links, microphone permission for voice chat, and a single-instance lock.

| File | Purpose |
| --- | --- |
| `electron/main.cjs` | Electron main process (CommonJS — the repo's `package.json` is `"type": "module"`, so `.cjs` is required). |
| `electron/preload.cjs` | Minimal `contextBridge` preload exposing `window.mashforge`. |
| `electron/electron-builder.yml` | Packaging config for Windows NSIS installer + portable exe. |
| `electron/installer.nsh` | NSIS custom uninstall hook that removes the `mashforge://` protocol registry key. |

## Runtime flows

### Development (`npm run electron:dev`)

`package.json` maps `electron:dev` to `node scripts/electron-dev.mjs`. That helper is expected to:

1. Start the backend (`npm run dev:server`, port `8787`) and Vite (`npm run dev:web`, `http://127.0.0.1:5180`) together — e.g. `npm run dev` via `concurrently`.
2. Wait until `http://127.0.0.1:5180` responds.
3. Spawn Electron with `MASHFORGE_DEV=1` and `VITE_DEV_URL=http://127.0.0.1:5180`, forwarding stdio and killing the dev servers when Electron exits.

In dev mode the main process does **not** start a backend. It loads `VITE_DEV_URL` or `http://127.0.0.1:5180` directly and expects the backend on `http://127.0.0.1:8787` (the server's default). If Vite is not up yet, the window retries the load up to 20 times (500 ms apart) before showing an error dialog.

### Production / built assets (`npm run electron:start`)

`electron:start` runs `npm run build && electron electron/main.cjs`. With no dev env vars set, the main process:

1. Resolves the app root (`app.getAppPath()` when packaged, the repo root when unpackaged).
2. Checks that `dist-server/server.mjs` and `dist/index.html` exist. If either is missing, it shows a clear error dialog (`MashForge could not start`) and quits.
3. Dynamically imports `dist-server/server.mjs` (ESM) and calls:

   ```js
   startServer({
     port: 0, // ephemeral port, avoids collisions
     dataDir: path.join(app.getPath("userData"), "data"),
     staticDir: path.join(appRoot, "dist"),
   });
   ```

4. Logs the returned URL (`[mashforge] Backend listening at http://127.0.0.1:<port>`) and loads it in the window.
5. On quit (`before-quit`), calls the server handle's `close()` and waits for it (with a 4 s safety timeout) before exiting.

On Windows the user data directory is `%APPDATA%\MashForge\data` (the app name is set to `MashForge` and `userData` is pinned before the single-instance lock, so it stays isolated from any installed reference app). The backend persists `mashforge-db.json` and `installs/` there.

## Environment variables

| Variable | Used when | Effect |
| --- | --- | --- |
| `MASHFORGE_DEV=1` | Any launch | Force dev mode: load `MASHFORGE_DEV_URL` / `VITE_DEV_URL` (default `http://127.0.0.1:5180`), do not start the bundled backend. |
| `MASHFORGE_DEV_URL` / `VITE_DEV_URL` | Unpackaged only | If set (and `MASHFORGE_DEV` is not `1`), enables dev mode and overrides the dev URL. Ignored in packaged builds. |
| `MASHFORGE_SERVER_URL` | Any launch | Remote-server mode: loads this `http(s)` URL and skips the bundled backend. Use it to point the desktop app at a host on your LAN (for example `http://192.168.1.24:8787`). |
| `MASHFORGE_HOST` | Bundled backend | Bind address for the bundled backend; default `127.0.0.1`. Set `0.0.0.0` (or use `npm run electron:lan`) so another PC can join. |
| `MASHFORGE_REGISTER_PROTOCOL=1` | Unpackaged dev | Opt in to `mashforge://` protocol registration during dev. Packaged builds always register it. |
| `MASHFORGE_DEVTOOLS=1` | Dev mode | Opens detached DevTools once the window is ready. |
| `MASHFORGE_DATA_DIR` | Backend only | Not used by Electron in production (main passes an explicit `dataDir`); applies when running the server standalone (`npm run server` / `npm run start`). |

## Required `package.json` scripts

These are already defined in the repo's `package.json`:

| Script | Command | Notes |
| --- | --- | --- |
| `build:server` | `esbuild server/index.ts --bundle --platform=node --format=esm --outfile=dist-server/server.mjs --packages=external` | Produces the ESM bundle exporting `startServer`. `express`, `ws`, and `cors` stay external and must remain in `dependencies`. |
| `electron:dev` | `node scripts/electron-dev.mjs` | See development flow above. |
| `electron:start` | `npm run build && electron electron/main.cjs` | Builds renderer + server bundle, then launches Electron against built assets. |
| `electron:lan` | `npm run build && node scripts/electron-lan.mjs` | Same as `electron:start` with `MASHFORGE_HOST=0.0.0.0` so invite links use your LAN address. |
| `electron:build` | `npm run build && electron-builder --config electron/electron-builder.yml` | `electron-builder` is in `devDependencies`; produces the Windows NSIS installer, portable exe, and `win-unpacked/`. |

## Window, IPC, and preload API

Frameless window: `1440x900` default, `1120x720` minimum, `#12100e` background, `frame: false`, `show: false` until `ready-to-show`, title `MashForge`. Icon is picked from the first existing path: `public/media/brand/icon.png`, `electron/icon.png`, `dist/media/brand/icon.png`.

`webPreferences`: `preload: electron/preload.cjs`, `contextIsolation: true`, `nodeIntegration: false`, `sandbox: false`, `webSecurity: true`. The application menu is removed (`Menu.setApplicationMenu(null)`).

### IPC channels (main process)

| Channel | Kind | Behavior |
| --- | --- | --- |
| `window:minimize` | `ipcMain.on` | Minimizes the sender's window. |
| `window:maximize` | `ipcMain.on` | Toggles maximize/unmaximize. |
| `window:close` | `ipcMain.on` | Closes the sender's window. |
| `window:isMaximized` | `ipcMain.handle` | Resolves `boolean`. |
| `window:maximized-changed` | main → renderer | Sent on `maximize` / `unmaximize` with the new boolean state. |
| `shell:openExternal` | `ipcMain.on` | Opens an `http(s)` URL in the system browser; anything else is ignored. |
| `deeplink` | main → renderer | Sends the in-app route (e.g. `/j/turbo-toucan-ynb6`). |

All handlers verify the sender belongs to the main window.

### `window.mashforge` (preload)

```ts
window.mashforge = {
  platform: string;            // process.platform
  isElectron: true;
  minimize(): void;
  maximize(): void;
  close(): void;
  isMaximized(): Promise<boolean>;
  onMaximizeChange(cb: (maximized: boolean) => void): () => void; // returns unsubscribe
  openExternal(url: string): void;
  onDeepLink(cb: (path: string) => void): () => void;             // returns unsubscribe
  appVersion: string;          // process.env.npm_package_version || "1.4.5"
};
```

## `mashforge://` protocol and deep links

- Registered with `app.setAsDefaultProtocolClient("mashforge")` in packaged builds, where it registers the installed `MashForge.exe`. The NSIS installer also writes `HKCU\Software\Classes\mashforge` in `customInstall` (`electron/installer.nsh`) so `mashforge://` works immediately after install, and the uninstaller removes it in `customUnInstall`. Unpackaged dev runs skip registration unless `MASHFORGE_REGISTER_PROTOCOL=1` is set, so testing the dev shell does not hijack the protocol handler of an installed reference app. Portable builds also skip runtime protocol registration because they run from a temporary extraction directory; install the NSIS build to register `mashforge://`.
- Supported links:
  - `mashforge://j/<code>` → `/j/<code>`
  - `mashforge://join/<code>` → `/j/<code>`
  - `mashforge:///j/<code>` and `mashforge://open/j/<code>` are also accepted; query strings are preserved.
- First launch on Windows/Linux: the URL is read from `process.argv`. macOS: handled via the `open-url` event.
- Already running: the single-instance lock forwards the second instance's `argv` to the primary window via `second-instance`, which focuses/restores the window and queues the deep link.
- Delivery: routes are queued until the renderer finishes loading, then sent on `deeplink` ~350 ms after `did-finish-load` so React effects have subscribed. If the app is already loaded, delivery is immediate.

## Security model

- **Permissions**: `session.defaultSession.setPermissionRequestHandler` and `setPermissionCheckHandler` allow only `media`, `microphone`, `audioCapture`, and `speaker-selection` from trusted origins (the dev server origin in dev; the ephemeral `http://127.0.0.1:<port>` origin in production). Camera-only `media` requests are denied; every other permission is denied.
- **External links**: `setWindowOpenHandler` opens `http(s)` URLs in the system browser via `shell.openExternal` and denies the popup. `will-navigate` and `will-redirect` allow only trusted origins; external `http(s)` targets open in the browser, `mashforge://` links are routed in-app, everything else is blocked.
- **No webviews**: `will-attach-webview` is prevented.
- **Crashes**: `render-process-gone` logs the reason and offers Reload/Quit; `did-fail-load` shows Retry/Quit (after dev retries); `unresponsive` is logged. Missing backend/renderer bundles show an error dialog before quitting.

## Packaging (`electron/electron-builder.yml`)

- `appId: com.mashforge.app`, `productName: MashForge`, output directory `release/`.
- `files`: `dist/**`, `dist-server/**`, `electron/**`, `package.json`. `extraMetadata.main` pins `electron/main.cjs`.
- `asar: true` (default). Production dependencies from `package.json` (`express`, `ws`, `cors`, and transitive deps) are packed into `app.asar/node_modules` automatically by electron-builder; devDependencies are excluded. Keep every runtime import of `server/` in `dependencies`, since `build:server` uses `--packages=external`.
- Windows targets: `nsis` (x64) and `portable` (x64).
  - NSIS installer: `release/MashForge-Setup-${version}.exe`, `oneClick: false`, `allowToChangeInstallationDirectory: true`, per-user install, desktop + Start Menu shortcuts.
  - Portable: `release/MashForge-Portable-${version}.exe` (separate `artifactName` so it does not collide with the installer).
- Protocol: `protocols: [{ name: MashForge, schemes: [mashforge] }]` lets the NSIS installer register `mashforge://` on Windows.
- Icon: `electron/icon.ico` (256×256) is checked in and wired to `win.icon`; `electron/icon.png` and `public/media/brand/icon.png` are used for the runtime window icon.
- Code signing / notarization is not configured; unsigned builds will trigger Windows SmartScreen warnings.
- `electron-builder` is installed and `npm run electron:build` has been executed for 1.5.1. Outputs: `release/MashForge-Setup-1.5.1.exe` (NSIS), `release/MashForge-Portable-1.5.1.exe`, and `release/1.5.1/win-unpacked/`. The 1.4.7 and earlier artifacts remain in `release/` as a recovery path; the frozen 1.4.7-rc, 1.4.6-rc, 1.4.5-rc, 1.4.4-rc, 1.4.3-rc, 1.4.2-rc, and 1.4.1-rc assets were not rebuilt. The packaged app includes `data/seed/**` (one built-in test mashup + 56 games) and all 72 game covers. The 1.5.1 unpacked and installer builds were tested with isolated `MASHFORGE_USER_DATA_DIR` for launch, title, preload `appVersion: "1.5.1"`, `/api/health` version `1.5.1`, onboarding → Discover with MashForge Test Lab, no third-party catalog or bot lobbies, Cobalt Crimson dark background `rgb(8, 10, 15)`, player search, friend requests by friend code/name/handle, local profile switching, and clean install/uninstall with protocol cleanup; the 1.4.1 packaged/installer evidence remains in `audits/results/1.4.1/evidence/packaged/` and `audits/results/1.4.1/evidence/installer/`.
- Upload, external-agent, mod-management, catalog, orchestration, collaboration, Copy to Agent, verification, templates, metadata, and provider features are implemented in the bundled backend and renderer (HTTP/WebSocket), not as new Electron IPC channels. The preload API remains the minimal window/deep-link surface described above; `mashforge://` protocol registration and the single-instance lock are unchanged.

## Verification

```bash
node --check electron/main.cjs
node --check electron/preload.cjs
```

Runtime smoke test (only when `dist-server/server.mjs` and `dist/index.html` exist):

```bash
npm run electron:start
```

Check the console for `[mashforge] Backend listening at http://127.0.0.1:<port>` and confirm the window loads, the titlebar buttons work, and no Electron process is left behind after closing.
