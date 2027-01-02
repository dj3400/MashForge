# Changelog

## 1.5.8 — chunked resilient uploads and discovery URL validation (2027-01-01)

### Fixed

- **Chunked, resilient mod uploads.** Added `POST /api/uploads/chunked/init`, `PUT /api/uploads/chunked/:id/chunk`, `POST /api/uploads/chunked/:id/complete`, and `DELETE /api/uploads/chunked/:id` (`server/uploads.ts`, `server/routes.ts`). Files over 4 MB and folders over 3 MB (packed as STORE ZIPs in-browser) now upload in 4 MB chunks with automatic retry, progress reporting, and cancellation — avoiding Cloudflare Tunnel's 100 MB per-request limit and transient network errors.
- **Restart-safe upload staging.** Persisted staged upload metadata (`.inspection.json`) to disk so upload previews remain committable across server restarts, while preserving the 1.5.5 `flushNow()` durability fix.
- **Shared server discovery validation.** `scripts/online-host.mjs` now strictly validates HTTPS tunnel URLs before writing/committing/pushing `public-server.json` (never publishes `"url": null`) and uses exponential backoff on failed pushes, while preserving the 1.5.7 `waitForPublicHealth` check and HTTP graceful shutdown.
- **CORS, upload UI & messaging.** Exposed `Content-Disposition` and `x-mashforge-*` headers via `Access-Control-Expose-Headers`, preserved target `gameSlug`/`adapterId` when adding files to an existing project, wired `projectId`/`onProgress`/`AbortSignal` through folder uploads, and updated local vs remote server messages.

### Verification

- `npm run typecheck`, `npm run build`, `npm run test:server` (95/95, including `v155`, `v156`, `v157`, and new `v158` regression tests), `npm run test:arena` (18/18), and `npm run test:audits` (23/23) pass.
- `npm run test:e2e` passes 66/66 with 0 page errors.
- Packaged 1.5.8 local smoke: `release/win-unpacked/MashForge.exe` launched with `MASHFORGE_LOCAL_ONLY=1` and isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, health `{ ok: true, version: "1.5.8" }`.
- Packaged 1.5.8 auto-discovery smoke: automatically connected to `http://127.0.0.1:8787/onboarding` with title `MashForge | Mashups and Mods`.
- Live shared server verified on both `http://127.0.0.1:8787` and `https://albert-disabled-ministry-bringing.trycloudflare.com` with `version: "1.5.8"` and all 3 existing profiles (`Dj3400`, `Player 279`, `Riden141`) intact.
- Packaging: `MashForge-Setup-1.5.8.exe` (146,726,175 bytes, SHA-256 `C1CD3F8F510E4F0BA2EF94C3668C755D0DD647090DF6AFA38C39949D2E8D358E`), `MashForge-Portable-1.5.8.exe` (134,027,810 bytes, SHA-256 `6BC3983E460B23CCE1379C5FD7ACA7944EEF2BFDC94A050C640ADAA4B38D0951`), and `release/win-unpacked/MashForge.exe` (250,926,080 bytes, SHA-256 `859BFE7A19C2BD6E062FD23E7060E8F0A881CFF349AF9A4378DB4E3137B44ADD`), unsigned.

### Includes everything from 1.5.5–1.5.7

- Durable uploads and Windows-safe HTTP graceful host shutdown (`1.5.5`).
- Epic launcher protocol launch, Epic manifest validation, and rescan clearing removed list (`1.5.6`).
- New Epic launcher (`eglv2`) support, tunnel host hardening, and UI flicker fixes (`1.5.7`).

## 1.5.7 - new Epic launcher support, tunnel host fix, flicker fix (2026-12-30)

### Fixed
- **New Epic Games Launcher (eglv2) support.** The current Epic launcher no longer writes legacy ProgramData `.item` manifests, so Epic games were invisible. Scans now also read `%LOCALAPPDATA%\com.epicgames.eglv2\installations.jsonl` (dir, namespace, artifact, launch exe, complete flag; last write wins per installation) plus `cache/manifest-summaries/<id>.json` for install size, and find the launcher exe under `%LOCALAPPDATA%\Epic Games\Launcher`. Legacy .item detection is unchanged.
- **Tunnel host self-lockout.** `scripts/online-host.mjs` now passes `MASHFORGE_HOST_TOKEN` to the server env so its graceful-shutdown call is authenticated when a token is configured (previously it would always 403 and fall back to force-kill).
- **UI flicker.** Page refreshes (GameLibrary and 11 other pages/panels) no longer flip back to skeleton loaders after first load; content stays visible while refreshing.

### Verification
- `npm run typecheck`, `npm run build`, `npm run test:server` (incl. new v157 eglv2 tests), `npm run test:arena`, `npm run test:audits`.
- Live local backend re-test (auth, Epic/Steam scan, projects, uploads, catalog, agents, lobbies, WebSocket, shutdown guards).
- ONLINE: attempt evidence in TEST-REPORT-v1.5.7-rc.md - cloudflared quick-tunnel hostnames failed to publish in 9/10 tries from this PC (NXDOMAIN); ngrok/bore/SSH relays unavailable without account/key. No ONLINE pass claimed.


## 1.5.6 - Epic launch + rescan fixes (2026-12-30)

### Fixed
- **Epic games now launch through Epic.** `launchGenericGame` gains an Epic fallback: when a game is from Epic (source/launcher = epic) and has no usable direct executable, it asks the Epic Games Launcher to run it via `com.epicgames.launcher://apps/<AppName>?action=launch&silent=true` (method `launcher`), instead of failing with Steam-only guidance. Direct-exe launch still takes priority when the exe exists (mods/anti-cheat safe). Invalid AppNames are rejected with Epic-specific rescan guidance.
- **Epic manifest hygiene.** Scans validate `AppName`, report invalid ones in the launcher errors, and surface the manifest `Namespace` in game metadata.
- **Rescan actually rescans.** Per-launcher rescans (Epic/Steam) and Epic manifest add/remove now clear the user's removed-games list before scanning, matching full "Rescan libraries" behavior — a game removed earlier reappears after a rescan instead of staying hidden.

### Verification
- `npm run typecheck`, `npm run build`, `npm run test:server` (incl. new v156 Epic tests), `npm run test:arena`, `npm run test:audits`.
- Live local backend re-test (auth, uploads, scan, launch dispatch, restart persistence).
- ONLINE / TWO-PC: not re-verified (no live tunnel host or second PC);


## 1.5.5 - durable uploads, Windows-safe host shutdown, dead-tunnel fallback removed (2026-12-30)

### Fixed
- **Upload commit durability.** The DB is now flushed to disk before an upload commit (and profile create / project create / project import) returns success. Previously the record was saved on a 120 ms debounce, so killing or restarting the server right after a 201 lost the committed project even though its files were on disk. Background saves now coalesce at 25 ms and re-flush if mutations land mid-write.
- **Windows host shutdown.** `scripts/online-host.mjs` now asks the server to flush and exit via `POST /api/host-shutdown` (loopback-only, optional `MASHFORGE_HOST_TOKEN`) and waits up to 8s before SIGTERM / `taskkill /F` as a last resort. On Windows, `proc.kill("SIGTERM")` does not run Node signal handlers, so the previous 2s force-kill could lose unflushed writes.
- **Dead shared-server fallback.** Removed the hard-coded `trycloudflare.com` quick-tunnel URL (ephemeral; it stopped resolving, leaving fresh installs with nowhere to upload). Discovery now health-probes the published URL before using it, falls back to the bundled local server when nothing reachable is found, and the unreachable-server dialog explains that uploads to the shared server are unavailable until the host is back.
- **Upload hardening.** Inspect uploads now retry twice on transient network / 502 / 503 / 504 failures, have a 10-minute timeout, and report offline-server guidance instead of a bare "Network error".

### Verification
- `npm run typecheck`, `npm run build`, `npm run test:server` (incl. new v155 flush-on-commit + host-shutdown tests), `npm run test:arena`, `npm run test:audits`.
- Local live re-test: real built server, upload commit followed immediately by SIGKILL, project present after restart.
- ONLINE / TWO-PC: not re-verified in the fix environment (no live tunnel host or second PC available); see TEST-REPORT-v1.5.4-rc.md.


## 1.5.4 — live shared server sync and onboarding handle fix (2026-12-29)

### Fixed

- **Remote onboarding & live server sync.** Updated the live shared server to serve the current UI and backend (no longer serving the older `1.5.2` onboarding page that hid the network password field) and updated the built-in `DEFAULT_SHARED_SERVER_URL` to `https://myspace-direct-proposal-mpeg.trycloudflare.com`.
- **Short & duplicate handle fix.** Updated `handleize` to pad short names to at least 3 characters and let the server generate unique handles when the user doesn't customize the handle field, preventing `INVALID_HANDLE` and `HANDLE_TAKEN` failures on signup.

### Verification

- `npm run typecheck`, `npm run build`, `npm run test:server` (82/82), `npm run test:arena` (18/18), and `npm run test:audits` (23/23) pass.
- Packaged 1.5.4 local smoke: `release/win-unpacked/MashForge.exe` launched with `MASHFORGE_LOCAL_ONLY=1` and isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, health `{ ok: true, version: "1.5.4" }`.
- Packaged 1.5.4 auto-discovery smoke: automatically discovered `http://127.0.0.1:8787/onboarding` with title `MashForge | Mashups and Mods`.
- Live shared server verified on both `http://127.0.0.1:8787` and `https://myspace-direct-proposal-mpeg.trycloudflare.com` with `version: "1.5.4"` and both existing profiles (`Dj3400` and `Player 279`) intact.
- Packaging: `MashForge-Setup-1.5.4.exe` (146,721,456 bytes, SHA-256 `B303BB40C32082F44444057B29159319B19F5E15F4F70CED1ECD4DD413619186`), `MashForge-Portable-1.5.4.exe` (134,026,611 bytes, SHA-256 `7B43478AE5937C8910BBBEFB9FE5A428546550A8943AB80D8ED2469A02501F59`), and `release/win-unpacked/MashForge.exe` (250,926,080 bytes, SHA-256 `51AC849011FC29CD769E711FAC4DBB399127EF1801C7433EA740634182A17AD9`), unsigned.

## 1.5.3 — reliability, security, and two-player polish (2026-12-29)

### Fixed

- **Electron startup & recovery.** Added synchronous `app:config` IPC so `window.mashforge.isRemoteServer` always reflects the active server mode (including after retries or fallback), `deeplink:ready` handshake so invite deep links are delivered reliably, remote `/api/health` probing before opening the window, and an unreachable-server dialog offering Retry, Start offline (local only), or Quit.
- **Auth, origin & session hardening.** Required authenticated WebSocket connections, enforced origin checks on HTTP/WS upgrades, disconnected revoked sessions' sockets, kept `isLocalRequest` strict across forwarded/cross-site headers, and enforced `LOCAL_ONLY` on host-only library scan and local-path import routes.
- **Multiplayer, lobbies & voice.** Hardened lobby launch checks (`NOT_IN_LOBBY`, `LOBBY_MASHUP_MISMATCH`, `NOT_HOST`), improved WebSocket heartbeat/reconnect handling, added ICE restart and output-device (`setSinkId`) support in voice chat, and cleaned up friend/DM/lobby state on sign-out.
- **Store & host resilience.** Added `.bak` snapshot recovery with Windows rename retries in `store.ts`, graceful shutdown and health-probe/auto-restart monitoring in `scripts/online-host.mjs`, and hash-deduplicated database backups.
- **UI polish.** Added a top-level React error boundary, separate sign-in error display and password validation on remote onboarding, custom window controls on onboarding, and fixed Settings microphone test cleanup and local profile switcher filtering.

### Verification

- `npm run typecheck`, `npm run build`, `npm run test:server` (82/82), `npm run test:arena` (18/18), and `npm run test:audits` (23/23) pass.
- `npm run test:e2e` passes 66/66 with 0 page errors.
- Packaged 1.5.3 local smoke: `release/win-unpacked/MashForge.exe` launched with `MASHFORGE_LOCAL_ONLY=1` and isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, health `{ ok: true, version: "1.5.3" }`, catalog total 1, 0 public lobbies.
- Packaged 1.5.3 remote smoke: launched against the live shared server tunnel (`https://reward-carb-geometry-engagement.trycloudflare.com/onboarding`), title `MashForge | Mashups and Mods`, running cleanly.
- Packaging: `MashForge-Setup-1.5.3.exe` (146,720,949 bytes, SHA-256 `195D17FE0E4FF453868D3456D2B8449EAF3C2F706ADDDCE16207F342D51AFD0C`), `MashForge-Portable-1.5.3.exe` (134,028,552 bytes, SHA-256 `0E27FD5F2E96BCA426FDBCA7512AC2C008C0BFD06EA631E4C393BAF8E8D25354`), and `release/win-unpacked/MashForge.exe` (250,926,080 bytes, SHA-256 `73FD8F7D6C4C6C4D9E618D74749DFF746D03BD2C68E7E732919BBE9085FF33BB`), unsigned.

## 1.5.2 — always save to the shared server (2026-12-29)

### Fixed

- The packaged app no longer falls back to a local-only backend when shared-server discovery fails. It uses the discovered shared server, then the built-in shared server URL, and only uses the bundled local backend when `MASHFORGE_LOCAL_ONLY=1` or in dev mode. Profiles and data are saved on the shared server.
- The shared host now copies `mashforge-db.json` into `backups/` every minute and keeps the latest 30 copies, so a server reset cannot silently wipe profiles.

### Verification

- `npm run typecheck`, `npm run build`, and `npm run test:server` (82/82) pass.
- `npm run test:e2e` passes 66/66.
- Packaged 1.5.2 local smoke: `release/1.5.2/win-unpacked/MashForge.exe` launched with `MASHFORGE_LOCAL_ONLY=1` and isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.5.2"`, catalog total 1 (`mashforge-test-lab`), 0 public lobbies; player search by friend code, display name, and `@handle`, the no-match message, clicking a password-protected profile, and boot auto sign-in all verified; real MashForge data hash unchanged.
- Discovery smoke (host): packaged 1.5.2 launched without `MASHFORGE_SERVER_URL` and loaded the local shared server `http://127.0.0.1:8787` automatically, showed the existing `Dj3400` profile as a one-click button, and auto-signed in to it.
- Discovery smoke (remote): packaged 1.5.2 with an unreachable `localUrl` loaded the public shared server automatically, showed existing profiles as non-clickable text, and did not offer the local-only profile switcher.
- Discovery fallback smoke: packaged 1.5.2 with an unreachable discovery URL still loaded the built-in shared server URL instead of starting a local backend.
- Persistence smoke: a profile created on the public shared server remained after the server process restarted, and the database backup file was present.
- Installer 1.5.2 smoke: silent install exited 0, installed version `1.5.2`, registered `mashforge://`, launched with preload `appVersion: "1.5.2"` and health `1.5.2`, catalog total 1, 0 public lobbies; silent uninstall exited 0, removed the executable and protocol key, and left the reference app and real MashForge data unchanged.
- Packaging: `MashForge-Setup-1.5.2.exe` (159,688,903 bytes, SHA-256 `1122BF8DFB7BBDCA03AE9B65B2038AF7F847B410D1A1D31D348D13D24C7E9A0B`) and `MashForge-Portable-1.5.2.exe` (147,002,376 bytes, SHA-256 `B5B9C928893D01717E170ECB7ABEB2214858D9D7674FB524279C1A83551E8933`), unsigned. The frozen `v1.5.1-rc` and earlier assets were not rebuilt or modified.

## 1.5.1 — remote onboarding cleanup (2026-12-29)

### Fixed

- On a remote server, the onboarding page now lists existing profiles as plain text with "Sign in below with your password, or create a new profile" instead of clickable local-only profile buttons that would fail with `LOCAL_ONLY`.
- The Settings profile switcher is hidden on remote servers; the host PC still shows it and still auto signs in locally.

### Verification

- `npm run typecheck`, `npm run build`, and `npm run test:server` (82/82) pass.
- `npm run test:e2e` passes 66/66.
- Packaged 1.5.1 local smoke: `release/1.5.1/win-unpacked/MashForge.exe` launched with `MASHFORGE_LOCAL_ONLY=1` and isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.5.1"`, catalog total 1 (`mashforge-test-lab`), 0 public lobbies; player search by friend code, display name, and `@handle`, the no-match message, clicking a password-protected profile, and boot auto sign-in all verified; real MashForge data hash unchanged.
- Discovery smoke (host): packaged 1.5.1 launched without `MASHFORGE_SERVER_URL` and loaded the local shared server `http://127.0.0.1:8787` automatically, showed the existing `Dj3400` profile, and auto-signed in to it.
- Discovery smoke (remote): packaged 1.5.1 with an unreachable `localUrl` loaded the public shared server automatically, showed existing profiles as non-clickable text, and did not offer the local-only profile switcher.
- Installer 1.5.1 smoke: silent install exited 0, installed version `1.5.1`, registered `mashforge://`, launched with preload `appVersion: "1.5.1"` and health `1.5.1`, catalog total 1, 0 public lobbies; silent uninstall exited 0, removed the executable and protocol key, and left the reference app and real MashForge data unchanged.
- Packaging: `MashForge-Setup-1.5.1.exe` (159,688,800 bytes, SHA-256 `5CACF764559764BADD4963B5F006754F7CD744FD8793BCCD4F7283D04DE7729F`) and `MashForge-Portable-1.5.1.exe` (146,999,247 bytes, SHA-256 `7C6132BE48EA6F7ADDB86F19A575D61C8F6B93654B1D03ECF02E539989961E54`), unsigned. The frozen `v1.5.0-rc` and earlier assets were not rebuilt or modified.

## 1.5.0 — automatic shared server (2026-12-29)

### Added

- The desktop app now discovers the current shared server in the background from `public-server.json` and connects automatically. On the host PC it probes `localUrl` first (`http://127.0.0.1:8787`) so local auto sign-in still works; other PCs use the public `url`. No URL entry is needed.
- `MASHFORGE_LOCAL_ONLY=1` forces the bundled local backend; `MASHFORGE_SERVER_URL` still overrides discovery; `MASHFORGE_DISCOVERY_URL` overrides the discovery file location.
- Onboarding and Settings copy now says "MashForge server" instead of "this PC" so remote and local modes are both accurate.

### Verification

- `npm run typecheck`, `npm run build`, and `npm run test:server` (82/82) pass.
- `npm run test:e2e` passes 66/66.
- Packaged 1.5.0 smoke: `release/1.5.0/win-unpacked/MashForge.exe` launched with `MASHFORGE_LOCAL_ONLY=1` and isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.5.0"`, catalog total 1 (`mashforge-test-lab`), 0 public lobbies; player search by friend code, display name, and `@handle`, the no-match message, clicking a password-protected profile, and boot auto sign-in all verified; real MashForge data hash unchanged.
- Discovery smoke: packaged 1.5.0 launched without `MASHFORGE_SERVER_URL` and loaded the shared server from `public-server.json` automatically.
- Installer 1.5.0 smoke: silent install exited 0, installed version `1.5.0`, registered `mashforge://`, launched with preload `appVersion: "1.5.0"` and health `1.5.0`, catalog total 1, 0 public lobbies; silent uninstall exited 0, removed the executable and protocol key, and left the reference app and real MashForge data unchanged.
- Packaging: `MashForge-Setup-1.5.0.exe` (159,689,284 bytes, SHA-256 `F7790C84E2E8922F552724C918215BF1C710C360D80280307BB90DBFDB733962`) and `MashForge-Portable-1.5.0.exe` (147,000,609 bytes, SHA-256 `55A95174F28C3CAC9C08A6EA255CA9F571EE36A8D0FE559F27ACC33F7684B13F`), unsigned. The frozen `v1.4.9-rc` and earlier assets were not rebuilt or modified.

## 1.4.9 — search by @handle (2026-12-28)

### Fixed

- Player search now strips a leading `@` from handle queries, so typing `@handle` in the Friends search field finds the same player as typing `handle`. Friend codes still ignore spaces, hyphens, and a leading `#`.

### Verification

- `npm run typecheck`, `npm run build`, and `npm run test:server` (82/82) pass, including a new assertion for `@handle` player search.
- `npm run test:e2e` passes 66/66.
- Packaged 1.4.9 smoke: `release/1.4.9/win-unpacked/MashForge.exe` launched with isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.9"`, catalog total 1 (`mashforge-test-lab`), 0 public lobbies; player search by friend code, display name, and `@handle`, the no-match message, clicking a password-protected profile, and boot auto sign-in all verified; real MashForge data hash unchanged.
- Installer 1.4.9 smoke: silent install exited 0, installed version `1.4.9`, registered `mashforge://`, launched with preload `appVersion: "1.4.9"` and health `1.4.9`, catalog total 1, 0 public lobbies; silent uninstall exited 0, removed the executable and protocol key, and left the reference app and real MashForge data unchanged.
- Packaging: `MashForge-Setup-1.4.9.exe` (159,688,713 bytes, SHA-256 `6B2FB800102A481EDEE33A88B40A586266E775C7B9F47EA0805DB3AE969E8D16`) and `MashForge-Portable-1.4.9.exe` (147,001,026 bytes, SHA-256 `AC3CF9FBE83F3026CFF99B8E8A086A0120FED85EB95810C49E3453867E210D2E`), unsigned. The frozen `v1.4.8-rc` and earlier assets were not rebuilt or modified.

## 1.4.8 — find players and local auto sign-in (2026-12-28)

### Added

- `GET /api/players/search?q=...` searches profiles on the current server by display name, handle, or friend code and returns each player's relation (`friend`, `pending`, or `none`).
- The Friends page now shows live search results as you type, with Add buttons for players who are not already friends or pending, and a clear message when no players match on the current server.
- `POST /api/auth/local-signin` signs in a local profile on this PC without requiring its network password. It is local-only and rejects forwarded, cross-site, and foreign-origin requests.

### Fixed

- Clicking a profile on this PC or reloading with a saved profile now signs in automatically even when the profile has a network password. Remote/network access still requires the password.
- The Friends page now explains when no other players are visible on the current server, so a server mismatch is obvious instead of looking like a broken friend code.

### Verification

- `npm run typecheck`, `npm run build`, and `npm run test:server` (82/82) pass, including new tests for player search and local sign-in guards.
- `npm run test:e2e` passes 66/66. The K5 collaboration harness now waits for the collaboration panel to finish loading before checking for the Start collaboration button, removing a pre-existing race.
- Packaged 1.4.8 smoke: `release/1.4.8/win-unpacked/MashForge.exe` launched with isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.8"`, catalog total 1 (`mashforge-test-lab`), 0 public lobbies; player search, friend-code lookup, display-name lookup, and local profile switching verified; real MashForge data hash unchanged.
- Installer 1.4.8 smoke: silent install exited 0, installed version `1.4.8`, registered `mashforge://`, launched with preload `appVersion: "1.4.8"` and health `1.4.8`, catalog total 1, 0 public lobbies; silent uninstall exited 0, removed the executable and protocol key, and left the reference app and real MashForge data unchanged.
- Packaging: `MashForge-Setup-1.4.8.exe` (159,689,405 bytes, SHA-256 `961E5CEB580478516E20125363F8DBFD8328805891D0F256297B02356B38C4A4`) and `MashForge-Portable-1.4.8.exe` (147,002,227 bytes, SHA-256 `0C80AC614406CB06CD30EB85D9BC4E907B512C22B9E80B77BEF43899948E1100`), unsigned. The frozen `v1.4.7-rc` and earlier assets were not rebuilt or modified.

## 1.4.7 — friend requests by handle, friend code, or name (2026-12-28)

### Fixed

- Friend requests now resolve a player by handle, friend code, or unique display name instead of only by handle. Friend codes are matched case-insensitively and ignore spaces, hyphens, and a leading `#`; handles still accept a leading `@`.
- Ambiguous display names return a clear error asking for a handle or friend code instead of guessing.
- The Friends page now accepts a handle, friend code, or name, shows the resolved player's name in the sent-request toast, and explains that the player must exist on the same MashForge server.
- `POST /api/friends/request` now accepts `handle`, `query`, `friendCode`, or `identifier` and returns the resolved `target` friend alongside the request.

### Verification

- `npm run typecheck`, `npm run build`, and `npm run test:server` (82/82) pass, including new tests for friend-code lookup and display-name lookup.
- Verified against a copy of the real database: `MASHFORGE-BJDH` and `Player 279` both resolve to the existing `Player 279` profile; an unknown name returns `PROFILE_NOT_FOUND`.
- Packaged 1.4.7 smoke: `release/1.4.7/win-unpacked/MashForge.exe` launched with isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.7"`, catalog total 1 (`mashforge-test-lab`), 0 public lobbies; adding friends by friend code, display name, and `@handle` all succeeded with no error toasts; real MashForge data hash unchanged (`D12B3327CF0F3E51B521F1400DDB04D8D1C2600C58BDD207E2FC450A795C2BE1`).
- Installer 1.4.7 smoke: silent install exited 0, installed version `1.4.7`, registered `mashforge://`, launched with preload `appVersion: "1.4.7"` and health `1.4.7`, catalog total 1, 0 public lobbies; silent uninstall exited 0, removed the executable and protocol key, and left the reference app and real MashForge data unchanged.
- Packaging: `MashForge-Setup-1.4.7.exe` (159,689,100 bytes, SHA-256 `08D32156830C114667E6000B256A5FCC23F30D2947FD5E3A98F8C142A80D6C52`) and `MashForge-Portable-1.4.7.exe` (146,999,735 bytes, SHA-256 `A0C6C0C961B06DDCA10B0EE292069D08012E8D2BD7D86EFECF2BFB1143513AEE`), unsigned. The frozen `v1.4.6-rc` and earlier assets were not rebuilt or modified.

## 1.4.6 — own backend, no third-party catalog, one built-in test mashup (2026-12-28)

### Changed

- Removed the third-party 72-mashup seed catalog and the built-in fallback mashups. MashForge now starts with one locally authored test mashup, **MashForge Test Lab** (Minecraft: Java Edition × Skyrim Special Edition), with multiplayer up to 16 players, invite links, public rooms, voice chat, Arena preview, install/uninstall, favorites, recent, and publishing flows.
- Removed seeded bot profiles, bot-hosted public lobbies, seeded friend requests, and the demo social graph from production. Bot profiles/lobbies/friends/requests/DMs are cleaned from existing local databases on launch; human profiles, local mashups, projects, installs, and settings are preserved. Demo bots remain available only behind `MASHFORGE_DEMO_BOTS=1` for automated tests and demos.
- Removed legacy environment fallbacks from the server and Electron shell. MashForge uses its own bundled Node/Express + WebSocket backend and `MASHFORGE_*` configuration only.
- Added `MASHFORGE_SEED_DIR` support for custom/test seed directories; production uses `data/seed` with the single test mashup.
- Added locally generated cover and gallery art for MashForge Test Lab: `public/media/covers/mashforge-test-lab.jpg`, `public/media/gallery/mashforge-test-lab-1.jpg`, and `public/media/gallery/mashforge-test-lab-2.jpg`.
- Updated Discover, Play Together, Friends, Create, onboarding, and Settings About for the clean-start catalog: empty states guide to Create/My Games, Quick Play and Quick lobby handle an empty catalog gracefully, and the lobby modal explains when no multiplayer mashups exist.
- Updated `data/seed/seed-report.json` and `public/media/.build-manifest.json` to remove external catalog URLs.
- App version bumped to **1.4.6** in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.

### Verification

- `npm run typecheck`, `npm run build`, `npm run test:server` (82/82), `npm run test:arena` (18/18), `npm run test:audits` (23/23), and `npm run test:e2e` (66/66) pass.
- Production-mode backend check: fresh data dir returns 0 bots, 0 public lobbies, 0 friends/requests, and the single `mashforge-test-lab` mashup; migration of a copy of the real database removes all 6 bots, 3 bot lobbies, bot friend links, bot requests, and bot DMs while preserving both human profiles and local mashups.
- Production-mode UI check: Discover shows MashForge Test Lab with no third-party catalog titles, Play Together shows 0 public lobbies and no bot names, Friends shows no bot names, Create shows the games grid and Surprise me, Game Library shows the 72 game covers, and Settings About shows `v1.4.6` with no 72-mashup claim.
- Packaging: `MashForge-Setup-1.4.6.exe` (159,688,737 bytes, SHA-256 `56D8B94F79BC7F3763EF9358FD05B7B8112EABCB0607665F8DB5419234D138F8`) and `MashForge-Portable-1.4.6.exe` (147,000,526 bytes, SHA-256 `8305F69BFF0B3150BBA77B8DD68950208A130F0C66B523066BD61EE23F3E173B`), unsigned. The frozen `v1.4.5-rc` and earlier assets were not rebuilt or modified.
- Packaged 1.4.6 smoke: `release/1.4.6/win-unpacked/MashForge.exe` launched with isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.6"`, onboarding → Discover with `MashForge Test Lab`, catalog total 1, 0 public lobbies, no third-party catalog titles, Quick Play opens PlayFlow for the test mashup, game covers and test media return HTTP 200; real MashForge data hash unchanged (`67DB9BFB9E9C4107C3864DECDD4139936BD84E09DD73B705228ACCCB1F2015BC`).
- Installer 1.4.6 smoke: silent install to a temp folder exited 0, installed version `1.4.6`, registered `mashforge://`, launched with isolated user data, preload `appVersion: "1.4.6"`, health `1.4.6`, catalog total 1 (`mashforge-test-lab`), 0 public lobbies; silent uninstall exited 0, removed the executable and protocol key, left the reference app and real MashForge data unchanged.

## 1.4.5 — Cobalt Crimson blue-red gradient and more game covers (2026-12-28)

### Changed

- Replaced the orange Obsidian Ember accents with the **Cobalt Crimson** blue-to-red gradient identity: cobalt `#3b82f6` and crimson `#ef4444` accents, blue-to-red gradients on primary buttons, active navigation, chips, progress bars, Quick Play, Surprise me, Quick lobby, and the anvil logo; cool slate panels (`#101622`) and blue/red ambient glows.
- Updated the anvil badge and wordmark to the blue-to-red gradient; regenerated `public/media/brand/icon.png`, `public/favicon.png`, `public/favicon.ico`, `electron/icon.png`, and `electron/icon.ico`.
- Added 16 game cover images for Steam-detected games that previously fell back to initials: God of War, ARC Raiders, Call of Duty, THE FINALS, Steamworks Common Redistributables, The Elder Scrolls IV: Oblivion Remastered, Marvel Rivals, ROB RUN, Game Compressor, Aimlabs, Islands of Nyne: Battle Royale, Vampire: The Masquerade - Bloodhunt, Sekiro: Shadows Die Twice, KovaaK's, Hogwarts Legacy, and Lossless Scaling. All 72 games in the library now have cover art.
- Updated the avatar color palette to blue/red/violet/teal tones and removed the remaining orange brand accents.
- Updated Settings → Appearance to “Cobalt Crimson” with a blue-to-red gradient swatch; Settings → About to `v1.4.5`.
- App version bumped to **1.4.5** in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.
- Packaging: `MashForge-Setup-1.4.5.exe` (159,463,589 bytes, SHA-256 `9EEBA6E7B967EB4422651B485937E15E767A96DAF9F242768D9C873CFEE04CAD`) and `MashForge-Portable-1.4.5.exe` (146,780,850 bytes, SHA-256 `580932AE8C23BE2D8ECBCFB965EE3EB5D214272F6D63ACD8EDE2B024E0721857`), unsigned. The frozen `v1.4.4-rc`, `v1.4.3-rc`, `v1.4.2-rc`, and `v1.4.1-rc` assets were not rebuilt or modified.

### Verification

- `npm run typecheck`, `npm run build`, `npm run test:server` (82/82), `npm run test:arena` (18/18), `npm run test:audits` (23/23), and `npm run test:e2e` (66/66; one J4 timing flake passed on rerun) pass.
- Packaged 1.4.5 smoke: `release/1.4.5/win-unpacked/MashForge.exe` launched with isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.5"`, onboarding → Discover, horizontal TopNav, no sidebar, page background `rgb(8, 10, 15)`, theme-color `#080a0f`, Quick Play opens PlayFlow, 48 visible card Play buttons, new game covers served with HTTP 200; real MashForge data hash unchanged.
- Installer 1.4.5 smoke: silent install to a temp folder exited 0, installed version `1.4.5`, registered `mashforge://`, launched with isolated user data, preload `appVersion: "1.4.5"` and health `1.4.5`; silent uninstall exited 0, removed the executable and protocol key, left the reference app and real MashForge data unchanged.

## 1.4.4 — sleek dark identity and one-click actions (2026-12-28)

### Changed

- Replaced the light blueprint-paper theme with the sleek dark **Obsidian Ember** identity: page `#080a0f`, panel `#11161f`, ember-orange `#ff7a1a`, cool slate text `#e6ebf2`, rounded 10–22px surfaces, soft depth shadows, glass titlebar/TopNav/Tools menu, and subtle ember/teal ambient glows.
- Replaced the hexagon “M” brand mark with a distinct orange rounded-square anvil badge and cream spark; regenerated `public/media/brand/icon.png`, `public/favicon.png`, `public/favicon.ico`, `electron/icon.png`, and `electron/icon.ico`.
- Added one-click actions: **Quick Play** in the TopNav and Discover header, always-visible **Play now** on mashup cards, **Surprise me** on Create, **Quick lobby** on MashForge Net, and a prominent **One-click start with a random profile** on onboarding.
- Updated Settings → Appearance to “Obsidian Ember,” Settings → About to `v1.4.4`, `index.html` theme-color to `#080a0f`, and Electron window background to `#080a0f`.
- App version bumped to **1.4.4** in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.
- Packaging: `MashForge-Setup-1.4.4.exe` (158,261,210 bytes, SHA-256 `04A7F89ADF5EB87BBCEF659B02E2689E5E3168AB230D2BDBD553518ABE1B35E1`) and `MashForge-Portable-1.4.4.exe` (145,591,215 bytes, SHA-256 `C1BB03F197CA82E918F8BE1E14F64B60C5081C1DB13FA7B25EBD942C54109C30`), unsigned. The frozen `v1.4.3-rc`, `v1.4.2-rc`, and `v1.4.1-rc` assets were not rebuilt or modified.

### Verification

- `npm run typecheck`, `npm run build`, `npm run test:server` (82/82), `npm run test:arena` (18/18), `npm run test:audits` (23/23), and `npm run test:e2e` (66/66) pass.
- One-click Playwright check: onboarding one-click start → Discover; TopNav Quick Play, Discover Quick Play, and mashup card Play now open PlayFlow; Create Surprise me opens the AI flow; Net Quick lobby creates and opens a lobby; no page errors.
- Packaged 1.4.4 smoke: `release/1.4.4/win-unpacked/MashForge.exe` launched with isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.4"`, onboarding → Discover, horizontal TopNav, no sidebar, page background `rgb(8, 10, 15)`, theme-color `#080a0f`, Quick Play opens PlayFlow, 24 visible card Play buttons; real MashForge data hash unchanged.
- Installer 1.4.4 smoke: silent install to a temp folder exited 0, installed version `1.4.4`, registered `mashforge://`, launched with isolated user data, preload `appVersion: "1.4.4"` and health `1.4.4`; silent uninstall exited 0, removed the executable and protocol key, left the reference app and real MashForge data unchanged.

## 1.4.3 — blueprint workshop identity (2026-12-28)

### Changed

- Replaced the dark warm-forge palette with a light blueprint-paper workshop identity: page `#f2ead8`, panel `#fffaf0`, ink `#1d2430`, forge-orange `#d9480f`, squared radii, ink borders, hard offset shadows, and a blueprint grid.
- Added `src/styles/identity.css` and updated `src/styles/tokens.css`; restyled the titlebar, TopNav, Tools menu, buttons, inputs, pills, tabs, panels, modals, toasts, notifications, command palette, onboarding, featured carousel, mashup/lobby/game/create cards, settings, about, play flow, lobby, friends, agents, multi-agent, and agent-bridge surfaces.
- Updated the brand mark to an ink-outlined hexagon and made the MASH/FORGE wordmark theme-aware; updated the Settings theme card to “Blueprint Paper.”
- Added `MASHFORGE_USER_DATA_DIR` support in `electron/main.cjs` for isolated packaged smoke tests; normal userData remains `%APPDATA%\MashForge`.
- App version bumped to **1.4.3** in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.
- Packaging: `MashForge-Setup-1.4.3.exe` (158,237,936 bytes, SHA-256 `71B212D73F81F190E8B2B2908133422431E5F87F91AFF752827BE5D20F1641CA`) and `MashForge-Portable-1.4.3.exe` (145,581,192 bytes, SHA-256 `ABF4DB042E8C2C91585920FD793AAC3115814A2D46ABBADCD4FA7D926B373385`), unsigned. The frozen `v1.4.2-rc` and `v1.4.1-rc` assets were not rebuilt or modified.

### Verification

- `npm run typecheck`, `npm run build`, `npm run test:server` (82/82), `npm run test:arena` (18/18), `npm run test:audits` (23/23), and `npm run test:e2e` (66/66) pass.
- Packaged 1.4.3 smoke: `release/1.4.3/win-unpacked/MashForge.exe` launched with isolated `MASHFORGE_USER_DATA_DIR`, title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.3"`, onboarding → Discover, horizontal TopNav, no sidebar, page background `rgb(242, 234, 216)`, titlebar `rgb(29, 36, 48)`; real MashForge data hash unchanged.
- Installer 1.4.3 smoke: silent install to a temp folder exited 0, installed version `1.4.3`, registered `mashforge://`, launched with isolated user data, preload `appVersion: "1.4.3"` and health `1.4.3`; silent uninstall exited 0, removed the executable and protocol key, left the reference app and real MashForge data unchanged.

## 1.4.2 — workshop identity (2026-12-28)

### Changed

- Replaced the left sidebar with a horizontal **TopNav** and **Tools** menu (Upload a mod, Mod Manager, Mod Catalog, Multi-Agent, Copy to Agent, AI Agents); core tabs are Discover, My Games, My Mashups, Create, Play Together, Friends, Tools, and Settings.
- Added a hexagon spark brand mark and two-tone MASH/FORGE wordmark; regenerated `public/media/brand/icon.png`, `public/favicon.png`, `public/favicon.ico`, `electron/icon.png`, and `electron/icon.ico`.
- Switched to a warm forge palette (`#12100e` page, `#1b1714` panel, `#ea580c` brand), Bahnschrift display type, Cascadia Mono metadata, squared controls, and a blueprint grid; updated titlebar copy to “MASHFORGE WORKSHOP.”
- Removed the unused “Collapse sidebar” setting from Settings → Appearance; updated `docs/CONTRACT.md` and `electron/README.md` for the new shell and tokens.
- App version bumped to **1.4.2** in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.
- Packaging: `MashForge-Setup-1.4.2.exe` (158,234,178 bytes, SHA-256 `50057CF08F5D185A5215C6025D42742980B6711278E99DCED966A9972C34350A`) and `MashForge-Portable-1.4.2.exe` (145,577,423 bytes, SHA-256 `4760BDA5E4DE8215900124537AAA20F560382E918CE978B7C76327400B83DB6E`), unsigned. The frozen `v1.4.1-rc` assets were not rebuilt or modified.

### Verification

- `npm run typecheck`, `npm run build`, `npm run test:server` (82/82), `npm run test:arena` (18/18), `npm run test:audits` (23/23), and `npm run test:e2e` (66/66) pass.
- Packaged 1.4.2 smoke: `release/1.4.2/win-unpacked/MashForge.exe` launched with title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.2"`, onboarding → Discover, horizontal TopNav present, no sidebar.
- Installer 1.4.2 smoke: silent install to a temp folder exited 0, installed version `1.4.2`, registered `mashforge://`, launched with preload `appVersion: "1.4.2"` and health `1.4.2`; silent uninstall exited 0, removed the executable and protocol key, and left the reference app unchanged.

## 1.4.1 — universal Agent Harness provider expansion (2026-12-27)

### Added

- **Priority-ordered provider set** (`server/agents/registry.ts`, `shared/types.ts`): Capy (priority 1, official REST API), DeepAI Code (priority 2, installed CLI), FreeCode (priority 3, FreeCode Desktop automation), and Freebuff (priority 4, interactive CLI), ahead of the existing OpenCode, Claude Code, Codex, Aider, Continue, Cline, Roo Code, and custom agents. Each provider exposes an honest integration label (`api`, `cli`, `desktop`, `cli-interactive`), provider status, capabilities, notes, and limitations.
- **Capy official API integration** (`server/agents/manager.ts`): `CAPY_API_KEY` bearer authentication, `/models` discovery, cloud Copy to Agent package upload via `POST /files`, thread creation, message attachment via `POST /threads/{id}/message`, SSE streaming via `GET /threads/{id}/stream?until=run`, returned archive download and Agent Bridge import, device mode (`CAPY_DEVICE_ID` + `CAPY_PROJECT_ID` with linked workspace), model selection, and cancellation via `POST /threads/{id}/interrupt`. The client parses Capy `_tag` errors and rate-limit retry hints, redacts the API key from errors and run records, handles LF/CRLF/CR SSE frames, comments, `retry`, `Last-Event-ID` reconnects, `done`/`error` frames, paginates messages and attachments, prefers `mashforge-return.zip`, stops automatic import on conflicts for manual review, skips executable/suspicious files, and completes unchanged archives without changes. Credential rotation/removal resets the connection test and acceptance record. The API key is masked and never written to task packages, instructions, exports, or logs.
- **DeepAI Code CLI integration** (`server/agents/manager.ts`, `server/agents/registry.ts`): detection of the installed DeepAI Code CLI, executable hash approval, `deepai chat -p ... --output-format stream-json`, `--model`, shell-permission mode mapping (`accept-edits` → `auto`), stream-json step parsing (`start`, `tool_start`, `tool_end`, `message_delta`, `result`), Electron asar-backed batch shim resolution, snapshots, diff review, rollback, cancellation, and failure recovery.
- **FreeCode Desktop automation** (`server/agents/freecode.ts`, `server/agents/manager.ts`): launches an isolated FreeCode instance with a temporary `FREECODE_HOME` and copied sign-in state, injects the MashForge project into the recent-project index, creates a chat through the bundled `window.localFreecode` preload API, sends the task with full approval mode, polls the turn snapshot, records tool steps, and cleans up the process tree. Snapshots, diff review, rollback, cancellation, and recovery are supported; Copy to Agent remains available as a fallback.
- **Freebuff interactive CLI** (`server/agents/freebuff.ts`, `server/agents/manager.ts`): detection, executable hash approval, `freebuff doctor` connection test, interactive prompt driving with piped stdin, completion detection when the coding-task prompt returns, process-tree cleanup, snapshots, diff review, rollback, cancellation, and recovery. Copy to Agent remains available as a fallback.
- **Provider status and acceptance recording** (`POST /api/agents/:id/acceptance`, `POST /api/projects/:id/agents/:agentId/copy-task`): exact status vocabulary (`NOT IMPLEMENTED`, `BLOCKED`, `CONNECTED`, `PARTIALLY SUPPORTED`, `FUNCTIONAL`, `ACCEPTED`, `REGRESSION`). `ACCEPTED` requires approval, a successful connection test, and non-mock evidence.
- **Agent Manager UI** (`src/pages/Agents.tsx`): priority provider cards, integration and status pills, Capy API key status, DeepAI auth note, model selector from discovered models, connection test results, Copy to Agent action, acceptance modal, and provider-specific form guidance.
- **Tests** (`server/__tests__/v141.test.ts`): provider registry/detection priority, asar batch shim resolution, 12 Capy regression tests (blocked without key, mock API run/import/rollback/cancellation/acceptance validation, authentication/rate-limit/malformed/network failures, SSE CRLF/comments/retry/Last-Event-ID reconnect, stream errors, pagination and attachment preference, malformed/missing/download-failure imports, unchanged archives, conflict detection, device mode with and without `CAPY_PROJECT_ID`, credential rotation/removal, and redaction), DeepAI CLI args/stream-json parsing, FreeCode/Freebuff Copy to Agent package creation/export, Freebuff interactive CLI driver with fake executable, and FreeCode Desktop preload/CDP driver with a fake CDP server.
- **Real Capy acceptance evidence** (`audits/results/1.4.1/evidence/capy/`): three real device-mode tasks through MashForge — bug fix (`package/scripts/score.js`, 29.2s first run, rollback restored the original file, 19.5s rerun accepted), multi-file feature (`en_us.json` + `features.json`, 39.0s), and test/debugging (`format.js` + `format.test.mjs`, 37.5s). All verified and accepted; invalid-model failure recovery left the project unchanged; cancellation interrupted the Capy thread and rollback restored the project. Real acceptance used the free `particle/particle-1` model because the organization has no Capy credits or plan; cloud mode remains implemented and mock-tested. Recorded as `ACCEPTED`.
- **Real DeepAI Code acceptance evidence** (`audits/results/1.4.1/evidence/deepai-code/`): three real tasks through MashForge — bug fix (`package/scripts/score.js`, 48.5s rerun after rollback verification), multi-file feature (`en_us.json` + `features.json`, 54.5s), and test/debugging (`format.js` + `format.test.mjs`, 54.0s). All verified and accepted; invalid-model failure recovery left the project unchanged; cancellation succeeded. Recorded as `ACCEPTED`.
- **Real FreeCode acceptance evidence** (`audits/results/1.4.1/evidence/freecode/`): three real tasks through MashForge — bug fix (`package/scripts/score.js`, 53.4s rerun after rollback verification), multi-file feature (`en_us.json` + `features.json`, 180.7s; FreeCode also added `package/pack.png`), and test/debugging (`format.js` + `format.test.mjs`, 60.5s). All verified and accepted; rollback restored the original file; cancellation left the project unchanged; a recovery task completed. Recorded as `ACCEPTED`.
- **Real Freebuff acceptance evidence** (`audits/results/1.4.1/evidence/freebuff/`): three real tasks through MashForge — bug fix (`package/scripts/score.js`, 20.3s rerun after rollback verification), multi-file feature (`en_us.json` + `features.json`, 32.6s), and test/debugging (`format.js` + `format.test.mjs`, 27.6s). All verified and accepted; rollback restored the original file; cancellation left the project unchanged; a recovery task completed. Recorded as `ACCEPTED`.
- **Common benchmark evidence** (`audits/results/1.4.1/evidence/common-benchmark.json`): DeepAI Code completed the common benchmark in 44.4s, FreeCode in 135.3s, Freebuff in 29.4s, and Capy in 26.7s, each with verified files. Capy used device mode with the free `particle/particle-1` model.
- **Provider status record** (`audits/results/1.4.1/provider-status.json`, `docs/PROVIDERS.md`): Capy `ACCEPTED`; DeepAI Code `ACCEPTED`; FreeCode `ACCEPTED`; Freebuff `ACCEPTED`. 1.4.1 is **approved as a release candidate for the provider expansion**; the separate 1.4.0 Family Beta audit remains `BLOCKED` on second-device checks.

### Changed

- `shared/types.ts` adds `AgentKind` values `capy`, `deepai-code`, `freecode`, `freebuff`; `AgentIntegration` (including `desktop`); `AgentProviderStatus`; and `integration`, `providerStatus`, `acceptance`, and `lastTest.models/defaultModel` fields.
- `server/agents/manager.ts` supports API, CLI, FreeCode Desktop, Freebuff interactive CLI, and Copy to Agent providers; `server/index.ts` passes Agent Bridge to the external agent manager; `server/routes.ts` adds acceptance and Copy to Agent task routes; `src/lib/api.ts` adds client methods.
- `server/agents/registry.ts` resolves Electron asar-backed batch shims so prompts containing quotes are passed safely to DeepAI Code.
- `server/agents/manager.ts` uses synchronous `taskkill` on Windows so cancelled process trees release work directories deterministically.
- App version bumped to **1.4.1** in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.
- `README.md`, `docs/PROVIDERS.md`, `docs/CONTRACT.md`, `docs/AUTHENTICATION.md`, `docs/AGENT-BRIDGE.md`, `docs/FEATURE-AUDIT.md`, and `docs/RELEASE-CANDIDATE.md` updated for 1.4.1.

### Fixed

- DeepAI Code prompts containing double quotes no longer fail with the batch-argument restriction; the launcher resolves to the Electron executable plus asar script.
- Cancelling a Windows agent run now waits for `taskkill` to finish, preventing locked work directories during cleanup.
- FreeCode and Freebuff connection tests now perform real provider checks (`freecode` Desktop sign-in status and `freebuff doctor`) instead of detection-only checks.
- Freebuff interactive completion detection counts the coding-task prompt incrementally so long runs are not missed when the captured output buffer is truncated.
- FreeCode Desktop runs use an isolated temporary `FREECODE_HOME` and clean up new OpenCode engine processes after each run.

### Verification

- `npm run typecheck` — pass
- `npm run test:server` — 82/82 pass (including 18 1.4.1 provider tests; 12 are Capy regression tests)
- `npm run test:arena` — 18/18 pass
- `npm run test:audits` — 23/23 pass
- `npm run build` — pass
- `npm run test:e2e` — 66/66 steps pass; 0 page errors; 3 expected console errors (409 from adding an existing friend, 404 from the intentionally bad invite handle, 404 from the L2 rollback fetch check)
- Real Capy acceptance — 3/3 device-mode tasks verified and accepted; rollback, failure recovery, and cancellation verified; `ACCEPTED`
- Real DeepAI Code acceptance — 3/3 tasks verified and accepted; rollback, failure recovery, and cancellation verified; `ACCEPTED`
- Real FreeCode acceptance — 3/3 tasks verified and accepted; rollback, cancellation, and recovery verified; `ACCEPTED`
- Real Freebuff acceptance — 3/3 tasks verified and accepted; rollback, cancellation, and recovery verified; `ACCEPTED`
- Common benchmark — DeepAI Code 44.4s, FreeCode 135.3s, Freebuff 29.4s, Capy 26.7s, each verified
- 1.4.1 artifacts — `MashForge-Setup-1.4.1.exe` (158,359,806 bytes, SHA-256 `126689D95A1F8BF774705EDF442435FECE6E09AA1AF7463B6454776505309FC0`), `MashForge-Portable-1.4.1.exe` (145,579,517 bytes, SHA-256 `C73ADE0A088E63DBC639341F443788F9C97F718DDE1179AEC1F799411152D421`), `win-unpacked/MashForge.exe` (250,922,496 bytes, SHA-256 `61AEB25D7AE372C5EF34431A2E84A8C6CC1A8764F7CC1B932C813060829D50A2`); unsigned
- Packaged app smoke — unpacked and portable 1.4.1 launched with title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.1"`, health `1.4.1`; portable created no install directory and left `mashforge://` unchanged; real MashForge data restored to original hash; reference app hash and `%APPDATA%\<reference app>` file count unchanged; protocol key absent at end. Evidence: `audits/results/1.4.1/evidence/packaged/results.json`.
- Installer smoke — `MashForge-Setup-1.4.1.exe` silent install exited 0, installed version `1.4.1`, registered `mashforge://`, launched with preload `appVersion: "1.4.1"` and health `1.4.1`; silent uninstall exited 0, removed the executable and protocol key, preserved `%APPDATA%\MashForge\data`; real data restored to original hash; reference app hash and file count unchanged. Evidence: `audits/results/1.4.1/evidence/installer/results.json`.
- 1.4.0 regression — existing authentication, verification, Copy to Agent, ZIP import/export, workspace permissions, cancellation, multi-agent orchestration, snapshots/rollback, project data, and installer/portable tests remain in the suite and pass.

## 1.4.0 — network authentication, verification evidence, and release audits (2026-12-26)

### Added

- **Audit framework** (`audits/`, `scripts/audit.mjs`, `scripts/audits/`): repeatable procedures for AUDIT-1 through AUDIT-9 with machine-readable checklists (`audits/checklists/AUDIT-1.json` … `AUDIT-9.json`), release gate table (`audits/release-gates.json`), JSON Schemas (`audits/schemas/`), generated procedure docs (`audits/procedures/`), and a CLI (`list`, `init`, `run`, `validate`, `certify`, `baseline`, `docs`).
- **Release-gate enforcement**: 1.4.0 requires Audits 1, 2, 3, 8, 9; 1.5.0 requires 2, 4, 5, 6, 8, 9; 1.6.0 requires 6, 7, 8, 9; 1.7.0 requires 4, 5, 6, 7, 8, 9; 1.8.0 requires all audits including Family Beta certification. Allowed release states are `PASS`, `CONDITIONAL`, `BLOCKED`, and `FAILED`; blocked/not-tested results are never converted into passes.
- **Audit 2 verification flags**: `buildVerified`, `installationVerified`, `launchVerified`, and `inGameVerified` are tracked independently and validated against their checks; one flag is never inferred from another.
- **Audit 3 test classification**: real-agent runs and simulated tests are reported separately; simulated tests never satisfy real-agent compatibility.
- **Audit 5 capacity rules**: real multi-machine/load-test evidence is required; the 256-player claim requires documented sustained-load testing, not a configuration setting or connection-only test.
- **Audit 6/7 Knowledge Core procedures**: governance and regression/reliability checklists are defined for the future Knowledge Core; the current baseline marks them blocked because the system is not implemented in 1.3.0.
- **Audit 8 security/recovery/release integrity**: archive safety, path traversal, executable handling, workspace isolation, permissions, credential protection, network authentication status, backup/restore, migration, installer upgrade/uninstall/reference app preservation, artifact hashes, code-signing status, and no-auto-execution checks.
- **Audit 9 release certification**: generated report with audit identifier/version, environment, coverage, passed/failed/blocked/not-tested checks, known limitations, outstanding risks, artifact hashes, code-signing status, and final decision.
- **1.4.0 certification** (`audits/results/1.4.0/`): regenerated with `npm run audit:baseline -- --release 1.4.0`; decision **BLOCKED**, `familyBetaReady: false`, 5 audits / 63 checks (54 passed, 0 failed, 9 blocked, 0 not tested). Audits 2, 3, 8, and 9 pass with real evidence; Audit 1 remains blocked only on the checks that require a separate physical Windows PC and two-device collaboration evidence.
- **Network authentication** (`server/auth.ts`, `server/routes.ts`, `server/ws.ts`, `server/store.ts`, client session handling): scrypt password hashing, opaque bearer session tokens stored hashed, 30-day sessions, login lockout, session listing/revocation, password changes, loopback-only legacy profile claim, `Authorization: Bearer` on API routes, and `Sec-WebSocket-Protocol: mashforge, <token>` on WebSocket connections. Local-only endpoints reject forwarded/tunneled requests, cross-site browser requests, and non-loopback origins; CORS is restricted to same-origin, local dev, and configured public origins. The client-supplied `x-profile-id` header is no longer accepted as identity.
- **Verification observation and evidence** (`server/verification.ts`, `server/routes.ts`, `src/components/VerificationPanel.tsx`): `observeLaunch` observes the launched game process/window on Windows; if observation was requested and no process is seen, launch is `blocked`; manual `passed` verification requires evidence.
- **Witcher 3 adapter fix** (`server/adapters/witcher3.ts`): resolves the actual OneDrive Documents `mods.settings` with explicit override support and writes `Enabled=true`/`Enabled=false` matching the game format.
- **Tests**: `scripts/audits/__tests__/audit.test.mjs` (23 tests) covers checklist/gate validity, status precedence, evidence requirements, Audit 2 flag independence, Audit 3 classification, failure/critical-failure handling, CONDITIONAL acceptance, Family Beta gating, Audit 9 generation, certification validation, and markdown rendering.

### Changed

- `package.json` adds `audit:list`, `audit:init`, `audit:run`, `audit:validate`, `audit:certify`, `audit:baseline`, `audit:docs`, and `test:audits`.
- `README.md`, `docs/CONTRACT.md`, and `docs/RELEASE-CANDIDATE.md` link to the audit framework and the 1.4.0 draft gate.
- App version bumped to **1.4.0** in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.
- `docs/AUTHENTICATION.md` added; `docs/VERIFICATION.md`, `README.md`, `docs/RELEASE-CANDIDATE.md`, `electron/README.md`, and `audits/README.md` updated for 1.4.0.

### Fixed

- Witcher 3 `mods.settings` now resolves the OneDrive Documents location (`Documents\The Witcher 3\mods.settings`) instead of the game directory, honors `MASHFORGE_WITCHER3_SETTINGS`, and writes `Enabled=true`/`Enabled=false`.
- Multi-agent orchestration now updates the orchestration status before the best-effort audit copy, so completed tasks reliably move the orchestration to `review` instead of racing with the audit copy.
- Verification launch no longer reports `passed` when launch observation was requested but no game process was observed.
- Manual verification passes without evidence are rejected.
- **Security and recovery hardening**: local-only endpoints reject forwarded/tunneled/cross-site/foreign-origin requests; CORS is allowlisted; WebSocket auth uses the `mashforge` subprotocol and rejects query-string tokens; ZIP imports enforce size/ratio limits; relative paths reject traversal, drive letters, UNC paths, null bytes, and reserved names; `safeJoin` rejects symlink/junction escapes; npm batch-agent shims resolve to direct executables and unsafe batch arguments are rejected; corrupt databases are backed up and reported; failed flushes retry; interrupted installs are marked failed on restart; uninstall recovers from missing backups; duplicate installs do not stack records; `start-online.mjs` verifies the `cloudflared` SHA-256; new AI profiles default `allowCommands` to `false`. See `docs/RELEASE-CANDIDATE.md` for details and scope.

### Verification

- `npm run typecheck` — pass
- `npm run test:server` — 64/64 (including 18 new 1.4 auth/authorization/verification/settings/hardening tests)
- `npm run test:arena` — 18/18
- `npm run test:audits` — 23/23
- `npm run build` — pass
- `npm run test:e2e` — 66/66 steps; 0 page errors; 3 expected console errors
- `npm run audit:list` — 9 audits, 1.4.0–1.8.0 gate table valid
- `npm run audit:docs` — generated `audits/procedures/AUDIT-1.md` … `AUDIT-9.md`
- `npm run audit:baseline -- --release 1.4.0` — regenerated results, Audit 9, `certification.json`, `certification.md`; decision **BLOCKED** (exit 2), 54 passed / 0 failed / 9 blocked / 0 not tested, `familyBetaReady: false`
- Real-agent Copy to Agent: Codex CLI 0.180.0 (29.0s), OpenCode 1.19.6 (13.2s, attempt 2), Aider 0.86.2 (12.7s) against local Ollama `qwen3.5:4b`; each completed the package workflow and MashForge accepted 2 files per agent. Evidence: `audits/results/1.4.0/evidence/real-agents/`.
- Real game: The Witcher 3 5.0.0.1145604 launch observed, in-game notification captured at 45s and 50s, manual behavior verification recorded with evidence, clean uninstall. Evidence: `audits/results/1.4.0/evidence/game-evidence.json` and `evidence/game/`.
- Network authentication probe: unauthenticated and `x-profile-id`-only requests rejected, password login and bearer access work, WebSocket token validation works, logout/password changes revoke sessions, LAN access requires authentication. Evidence: `audits/results/1.4.0/evidence/auth-evidence.json`.
- Data migration: 1.3.0 data (7 profiles, 1 project, 9 project files, settings, AI settings) preserved on 1.4.0; auth records initialized. Evidence: `audits/results/1.4.0/evidence/migration-evidence.json`.
- Installer: 1.3.0 install → 1.4.0 upgrade → launch → uninstall → reinstall → launch → uninstall → clean install → launch → clean uninstall all passed; data preserved; executables and `mashforge://` protocol key removed on uninstall; original reference app hash and `%APPDATA%\<reference app>` file count unchanged; real MashForge data restored to original hash. Evidence: `audits/results/1.4.0/evidence/installer/`.
- Portable: `MashForge-Portable-1.4.0.exe` launched with title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.0"`, health `1.4.0`; no install directory or `mashforge://` protocol key was created; real data restored to original hash. The portable build still uses the shared `%APPDATA%\MashForge` data directory. Evidence: `audits/results/1.4.0/evidence/portable/`.
- Release artifacts: `MashForge-Setup-1.4.0.exe` (158,345,351 bytes, SHA-256 `5A9D1AAD6E46403CDC1D41376301583A9C62B490AC2D4CD57576F193FC62AC93`), `MashForge-Portable-1.4.0.exe` (145,567,159 bytes, SHA-256 `C756B35086567A9B2D9039BDA7944FD92FA069BF40FB6C9E8B18FA8722E58BA1`), `win-unpacked/MashForge.exe` (250,922,496 bytes, SHA-256 `E1DC746ACDAF7404D52AB3B9B4AEFDF0F3F3484A85C41C3CB0FB5463E9F93A97`); all unsigned.

## 1.3.0 — agent-independent modding workspace (2026-12-26)

### Added

- **Copy to Agent / Agent Bridge** (`server/agentBridge.ts`, `/agent-bridge`, project **Copy to Agent** tab, `src/components/CopyToAgentPanel.tsx`): portable task packages (`START-HERE.md`, `TASK.md`, `AGENTS.md`, `PROJECT-CONTEXT.md`, `RETURN-CHECKLIST.md`, `mashforge-task.json`, context snapshots, and project files) in `complete`, `instructions-only`, or `selected` modes; zip export; regenerate; result import from zip/files/report; change detection (`added`, `modified`, `deleted`, `renamed`, `unchanged`, `missing`, `conflict`); executable/suspicious-file flags; selective accept/reject; snapshot before accept; rollback; unsafe-path rejection; report/result parsing. No MashForge plugin, MCP server, account, API key, or special agent command is required.
- **Specialized roles** (`server/agents/roles.ts`): Researcher, Designer, Developer, Tester, and Reviewer definitions with focus, deliverables, instructions, default task title/prompt, and acceptance criteria. Roles are provider-independent and available for Copy to Agent tasks, built-in AI runs, and multi-agent orchestration tasks.
- **Real creation templates** (`ModTemplate` on every adapter): explicit templates with creation level (`native`, `scaffold`, `source-project`, `import-only`), scaffolded files, build requirements, install method, validation, limitations, and required tools. Added Minecraft data pack, Stardew Content Patcher pack, Bethesda plugin-data scaffold, Witcher script scaffold, Cyberpunk CET Lua and redscript scaffolds, BG3 source project, BepInEx config pack, and GMod Lua addon templates alongside existing resource pack/SMAPI/folder/plugin scaffolds.
- **Project lifecycle metadata** (`PATCH /api/projects/:id`): name, description, version, changelog, tags, game version, loader, license, source URL, compatibility, build config, and dependencies; lifecycle history events (`created`, `updated`, `template`, `build`, `validation`, `install`, `uninstall`, `enable`, `disable`, `launch`, `publish`, `import`, `export`, `rollback`, `verification`, `agent`, `agent-bridge`, `catalog`); release artifacts with name, path, size, SHA-256, kind, and reproducibility; artifact download route with hash header; deterministic reproducible file-based builds.
- **Verification workflow** (`server/verification.ts`, `/projects/:id` **Verify** tab, `src/components/VerificationPanel.tsx`): stages `structure`, `dependencies`, `build`, `integrity`, `install`, `preserve`, `launch`, `behavior`, `uninstall`; statuses `passed`, `warning`, `failed`, `blocked`, `skipped`, `not-tested`; overall `verified`, `partial`, `blocked`, `failed`, `not-tested`; explicit `buildVerified`, `installationVerified`, `launchVerified`, `inGameVerified` flags; manual verification records with notes/evidence; report history; lifecycle events; WebSocket `verification:update`.
- **Provider upgrades** (`server/ai.ts`, Settings → AI & modding): LM Studio provider kind; model discovery (`GET /api/ai/models`, `GET /api/ai/providers/:id/models`); `contextLimit`, `timeoutMs`, `maxRetries`, and `workspaceAccess` (`project`, `read-only`, `none`); explicit fallback provider (`fallbackProviderId`, `allowFallback`) that never silently switches to a paid provider; classified provider errors (`auth`, `quota`, `rate-limit`, `unavailable`, `model`, `context`, `timeout`, `network`, `invalid-response`, `unknown`) with suggestions; provider test results include error details and Copy to Agent availability; `defaultRole` setting.
- **Catalog metadata and verification** (`server/modCatalog.ts`): publish `sourceUrl`, `license`, `releaseNotes`, compatibility/version metadata; verified badge; `POST /api/mod-catalog/:slug/verify` archive SHA-256 verification; version metadata display.
- **UI integration**: `/agent-bridge` page (`src/pages/AgentBridge.tsx`), Copy to Agent buttons in Project/Create/Agents/Settings/Multi-Agent/Game Workspace, template selection cards/details in Create and Game Workspace, template badges in project lists, Verify tabs/pills in Project/Game Workspace/Mod Manager, metadata modal, lifecycle/snapshot history, release artifact downloads, AI role selector, provider error/fallback/suggestion display, LM Studio/model discovery/context/timeout/retry/workspace-access/fallback/default-role controls, catalog publish metadata fields and hash verification, and `src/styles/v13.css`.
- **Documentation**: `docs/AGENT-BRIDGE.md`, `docs/VERIFICATION.md`, `docs/TEMPLATES.md`; updated README, contract, audit, release-candidate notes, server README, and Electron README.
- **Regression tests**: `server/__tests__/v13.test.ts` (8 tests) covers Agent Bridge packages/import/selective accept/rollback, verification stages and manual records, provider upgrades and fallback, templates, metadata/artifacts/reproducible builds, orchestration roles + Copy to Agent integration, and catalog metadata/hash verification. E2E section L (L1–L10) covers Agent Bridge, verification, templates, metadata, provider settings, catalog verification, and multi-agent Copy to Agent.

### Changed

- `shared/types.ts` adds templates, project metadata/lifecycle/artifact types, provider error/model/fallback/settings fields, roles, Agent Bridge types, and verification types.
- `server/store.ts` persists Agent Bridge tasks/imports, verification reports, project metadata/history/artifacts, and provider/settings additions while merging older databases.
- `server/mods.ts` supports templates, metadata updates, lifecycle events, release artifacts, reproducible builds, and artifact downloads.
- `server/agents/orchestrator.ts` supports roles and `copy-to-agent` task mode; accepted bridge imports complete orchestration tasks and move them to review.
- `server/adapters/*` declare templates and creation levels; BG3 now creates an honest source project (not a `.pak`) and reports support level `partial`; Cyberpunk reports `partial` with CET Lua/redscript scaffolds.
- `server/routes.ts` adds 1.3 routes; `server/ws.ts` broadcasts `agent-bridge:update` and `verification:update`.
- Version bumped to `1.3.0` in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.
- Windows packaging produces `MashForge-Setup-1.3.0.exe`, `MashForge-Portable-1.3.0.exe`, and `win-unpacked/MashForge.exe`; 1.2.0 artifacts remain in `release/`.

### Fixed

- `enforceContextLimit` now trims total conversation characters to the configured context budget instead of only trimming the newest message.
- Agent Bridge import unwrapping recognizes report/result files at the archive root without requiring a nested folder.
- `manifestFromFile` preserves `modType`, `templateId`, `license`, `sourceUrl`, `tags`, `changelog`, and `compatibility`.
- Verification uninstall looks up the install record by ID so uninstall/restore checks use the correct record.
- Cyberpunk CET Lua validation uses a safe slug; BG3 install without a `.pak` returns an explicit `BG3_PAK_REQUIRED` error.
- v12 BG3 expectations updated for the new honest source-project creation and `partial` support level.

### Verification

- `npx tsc --noEmit` — pass
- `npm run test:server` — 46/46 (38 existing + 8 new 1.3 tests)
- `npm run test:arena` — 18/18
- `npm run build` — pass
- `npm run test:e2e` — 66/66 steps; 0 page errors; 3 expected console errors (409 from adding an existing friend, 404 from the intentionally bad invite handle, 404 from the L2 rollback fetch check); new screenshots include `agent-bridge.png`, `agent-bridge-import.png`, `project-verify.png`, `project-details.png`, `create-templates.png`, `multi-agent-copy.png`, `multi-agent-bridge.png`, `multi-agent-merged.png`, `settings-ai-13.png`, `agents-copy.png`, `mod-catalog-verified.png`, `game-workspace-templates.png`, `mod-manager-13.png`
- Real-world Copy to Agent validation: Codex CLI 0.180.0 (52s), OpenCode 1.19.6 (46s), and Aider 0.86.2 (14s) each received a real exported package, edited `package/assets/minecraft/lang/en_us.json`, created a proof file, `AGENT-REPORT.md`, and `mashforge-result.json`, and returned files that MashForge imported, previewed, and accepted into the project (2 files each). Codex wrote its report/result as UTF-16LE via PowerShell; UTF-16 BOM decoding was added to Agent Bridge and covered by a test. See `docs/RELEASE-CANDIDATE.md` for details.
- Windows packaging and installer verification: `MashForge-Setup-1.3.0.exe`, `MashForge-Portable-1.3.0.exe`, and `win-unpacked/MashForge.exe` built; packaged/portable smoke checks passed (title, preload `appVersion: "1.3.0"`, health `1.3.0`, 12 adapters/15 templates, `/agent-bridge` and other 1.3 routes); 1.2.0 → 1.3.0 upgrade, clean install, launch, uninstall, reinstall, data/profile preservation, and `mashforge://` registration/cleanup passed; original reference app untouched. See `docs/RELEASE-CANDIDATE.md`.

## 1.2.0 — universal modding ecosystem (2026-12-25)

### Added

- **Game adapters** (`server/adapters/`): `bethesda-data` (Skyrim SE, Fallout 4), `witcher3-mods`, `cyberpunk2077`, `bg3-pak`, `bepinex-plugins`, `gmod-addon`, `gta5-scripts`, `terraria-tmodloader`, `unsupported-content-restricted` (Counter-Strike 2), plus the existing Minecraft, Stardew Valley, and generic overlay adapters. Each adapter declares an honest support level (`full`, `partial`, `import-export`, `unsupported`), capabilities, requirements, and support notes.
- **Mod Manager** (`/mods`, `server/modManager.ts`): project status across games, dependency checks and dependency graph, duplicate/conflict detection, load order, conflict resolution (keep winner or disable loser), enable/disable, and uninstall. Bethesda manages `plugins.txt`; Witcher 3 manages `mods.settings`; adapters without load order reject reordering with an explanation.
- **Multi-Agent orchestration** (`/multi-agent`, `server/agents/orchestrator.ts`): isolated task work copies, per-task external agents, auto-split (inspect/plan, implement, validate/build) or custom tasks, task diff review, merge with `fail-on-conflict` or `last-wins`, primary-project snapshot before merge, rollback merge, retry, and cancel. Orchestration is external-agent-only; the built-in agent remains available for single-agent runs.
- **Self-hosted Mod Catalog** (`/mod-catalog`, `server/modCatalog.ts`): publish project archives with metadata/visibility, search/filter/sort, SHA-256-verified downloads, favorites, download history, install into another profile, version history, unpublish, and delete. Download counts increment only on real downloads; executables are warned about and never executed.
- **Collaboration** (`server/collab.ts`, project **Collaborate** tab): sessions with owner/editor/reviewer/viewer roles, invites by handle, file proposals, approval before apply, snapshot before apply, sync, and role enforcement. Collaborators can read the project; lobby membership does not grant project access.
- **Game Workspace** (`/games/:slug`): per-game compatibility, support level, install path, projects, mod status, load order, and quick actions.
- **Unified library/UI improvements**: favorites, support-level filters, workspace views, network diagnostics in Settings, new sidebar entries, and `src/styles/v12.css`.
- **Upload detection** for the new adapter formats (Bethesda plugins, Witcher folders, BG3 `.pak`, BepInEx, GMod addons, GTA scripts, Terraria `.tmod`, unsupported CS2 content).
- **Seed catalog**: added Fallout 4, The Witcher 3, Cyberpunk 2077, Baldur's Gate 3, Valheim, and Lethal Company with generated cover art.
- **Regression tests**: `server/__tests__/v12.test.ts` (11 tests) covers the capability matrix, all new adapters, upload detection, orchestration, catalog, collaboration, and library/network state. E2E section K covers Mod Manager, Mod Catalog, Multi-Agent, Game Workspace, and Collaboration.

### Changed

- `shared/types.ts` adds adapter support levels, mod status/dependency/conflict/load-order types, orchestration types, catalog listing types, collaboration types, and library workspace/favorite fields.
- `server/store.ts` persists catalog listings, collaboration sessions, orchestrations, and library favorites/workspace state while merging older databases.
- `server/mods.ts` and `server/uploads.ts` support the new adapters and formats; `server/routes.ts` adds the 1.2 REST routes; `server/ws.ts` broadcasts catalog/collaboration/orchestration updates.
- `server/adapters/util.ts` prunes empty directories created by overlay installs on uninstall.
- Version bumped to `1.2.0` in `package.json`, `package-lock.json`, About page, server health, and Electron preload fallback.
- Windows installer now removes the `mashforge://` protocol registry key on uninstall.

### Fixed

- Witcher 3 uninstall preserves unrelated `mods.settings` sections and always installs `mod<slug>` folders.
- BG3 `modsettings.lsx` updates preserve unrelated modules; LSX attributes with `type` between id/value are parsed correctly.
- Overlay uninstall uses installed SHA-256 checks and disabled-mod cleanup so it does not clobber or resurrect other mods.
- Directory backups use a `.mashforge-directory-backup` marker; disabled Terraria/Cyberpunk/Bethesda/GTA files stay isolated.
- `manifestFromFile` preserves `loader`, `gameVersion`, and `loadOrder`; exports exclude `.mashforge`.
- Unsupported CS2 imports are blocked; collaborator project reads fall back to collaboration membership; `ensureSession` checks existing sessions before owner-only project lookup.
- Mod Catalog publish/install works for both Minecraft project archives and BG3 import-export projects.

### Verification

- `npx tsc --noEmit` — pass
- `npm run test:server` — 38/38 (27 existing + 11 new 1.2 tests)
- `npm run test:arena` — 18/18
- `npm run build` — pass
- `npm run test:e2e` — 56/56; 0 page errors; 2 expected console errors (409 from adding an existing friend, 404 from the intentionally bad invite handle); screenshots include `mod-manager.png`, `mod-catalog.png`, `multi-agent.png`, `game-workspace.png`, `collaboration.png`
- Real-world validation (10/10 steps): real Steam scan detected 17 games including Skyrim SE and The Witcher 3; real Skyrim SE adapter installed, disabled, enabled, and uninstalled in the actual game folder with `plugins.txt` restored; real Witcher 3 adapter installed, toggled, and uninstalled in the actual `Mods` folder; real Ollama `qwen3.5:4b` provider test and built-in agent run edited a Minecraft project; deliberately broken project JSON failed validation and rollback restored the snapshot; real Codex CLI 0.180.0 ran through Agent Manager and reject rolled back its file; two Codex-backed external agents completed independent orchestration tasks and merged; catalog publish, search, SHA-256-verified download, and install into another profile succeeded.
- Packaged app (`release/win-unpacked/MashForge.exe` and `release/MashForge-Portable-1.2.0.exe`): title `MashForge | Mashups and Mods`; preload `isElectron: true`, `appVersion: "1.2.0"`; `/api/health` version `1.2.0`; 12 adapters; 17 real Steam games detected; `/mods`, `/mod-catalog`, `/multi-agent`, `/games/minecraft-java`, and `/settings` routes rendered.
- Installer: 1.1.0 silent install → 1.2.0 upgrade exit 0, exe file version `1.2.0`, app data hash unchanged; installed 1.2.0 launch preserved profiles; uninstall removed app files and `mashforge://` registry while preserving `%APPDATA%\MashForge\data`; reinstall and second uninstall preserved data.
- See `docs/RELEASE-CANDIDATE.md` for the full 1.2.0 artifact and caveat record.

## 1.1.0 — Steam/Epic library, uploads, and bring-your-own agents (2026-12-25)

### Added

- **Unified Game Library** (`/games`): Steam, Epic, GOG, Riot, Xbox, manual installs, and catalog games in one view with launcher panels, search/filters, compatibility, and project actions.
- **Read-only Steam discovery** (`server/launchers/steam.ts`): registry/default paths, `libraryfolders.vdf`, multiple libraries and drives, detailed `appmanifest_*.acf` metadata, missing-install detection, manual extra libraries, and no writes to Steam files.
- **Read-only Epic discovery** (`server/launchers/epic.ts`): local `.item` manifests, missing/incomplete install detection, launcher executable detection, and manual manifest folders.
- **Upload & Import** (`/upload`, `server/uploads.ts`): drag/drop and file/folder pickers, local staging, progress, ZIP/archive inspection preview, Minecraft resource pack / SMAPI / MashForge project detection, single-file classification, duplicate detection by SHA-256 and name, executable/script warnings, safe fallback for unsupported files, import as a new project, and add-to-project with a rollback snapshot. Uploaded files are never executed automatically.
- **Bring your own coding agent** (`/agents`, `server/agents/`): Agent Manager for the built-in agent plus OpenCode, Claude Code, Codex, Aider, Continue, Cline, Roo Code, and custom CLI agents; installed-CLI detection, capability reporting, default and per-project assignment, explicit approval with file/shell permissions and executable SHA-256, executable-change blocking, test/version checks, snapshot-before-run, streamed output, cancellation, and accept/reject review with rollback.
- **Shared MashForge Task Contract** (`server/agents/contract.ts`): the same 10-section contract for the built-in and external agents, rendered into `AGENTS.md`, `CLAUDE.md`, `.conventions.md`, `.clinerules`, `.roo/rules`, `.continue/rules`, system prompt, or stdin; audit copies under `.mashforge/agents/<runId>/`.
- **Project workspace integration**: agent selector/assignment, approval and permission status, external run review, and an **Upload files** action.
- **Settings integration**: AI & modding tab links to Agent Manager and accepts a default agent.
- **Regression tests**: `server/__tests__/v11.test.ts` covers Steam/Epic discovery, uploads, external-agent approval/integrity/snapshot/review/rollback, stdin contracts, cancellation, executable-change blocking, contract equivalence, and agent detection/assignment. E2E section J covers Game Library, upload preview/import, project upload entry, Agent Manager, and Settings link.

### Changed

- `server/gameScan.ts` now merges launcher metadata, install status, missing games, manual overrides, and demo/removed state while preserving the 1.0 `parseAppManifestAcf` shape.
- `server/mods.ts` supports file-only projects, adding files to an existing project with a snapshot, and source/import metadata.
- `server/ai.ts` uses the shared task contract and records `agentId`/`agentKind`/`contractVersion` on runs.
- `server/store.ts` persists extra Steam/Epic folders, launcher state, external agents, per-project assignments, and the default agent while merging older databases.
- Version bumped to `1.1.0`; About page and Electron preload fallback updated.

### Fixed

- Epic discovery no longer lists every drive letter as a missing manifest folder; only existing auto-detected manifest folders are shown.
- Explicit empty argument templates are preserved for stdin-style external agents.
- Existing game-scan test fixture now creates the Epic install folder so the test reflects an installed game under the new missing-install semantics.

### Verification

- `npx tsc --noEmit` — pass
- `npm run test:server` — 27/27
- `npm run test:arena` — 18/18
- `npm run build` — pass
- `npm run test:e2e` — 51/51 (1 expected console 409 from adding an existing friend; 0 page errors)
- Real built-in agent with local Ollama `qwen3.5:4b`: provider test OK; run completed; renamed diamond to `Real Crystal`; validated and built.
- Real Codex CLI 0.180.0 through MashForge Agent Manager using local Ollama: approved, tested, run completed, created `hello.txt`, review reject rolled back the file.
- Windows packaging: see `docs/RELEASE-CANDIDATE.md` for the 1.1.0 artifact verification.

## 1.0.0 — release candidate (2026-12-25)

### Added

- Real mod project platform: scaffold, import, file editing, validation, build, install, enable/disable, uninstall with backup/restore, launch, publish, export, history/rollback.
- Game adapters:
  - `minecraft-resourcepack` — real Minecraft Java resource pack with `pack.mcmeta`, language overrides, generated PNG textures/icon, zip build, install into `.minecraft/resourcepacks`, backup/restore, launcher detection.
  - `stardew-smapi` — real SMAPI C# mod project (`manifest.json`, `.csproj`, `ModEntry.cs`), `dotnet build` against SMAPI assemblies, install into `Mods/`, launch through SMAPI.
  - `generic-overlay` — imports existing mod archives into a chosen game folder with per-file backup/restore.
- AI provider configuration (OpenAI, Anthropic, Ollama, OpenAI-compatible) with masked API keys, provider test, model selection, and agent permissions.
- Tool-using coding agent: project inspection, multi-file read/write/delete, shell build/test commands, validation/build tools, WebSocket progress, cancellation, run history, rollback snapshots.
- Project workspace page (`/projects/:id`) with file tree, editor, agent panel, history, install/launch controls, export, publish, and delete.
- Settings → AI & modding tab and per-game install/executable/mods/Steam path configuration.
- Real game launch pipeline for published mod projects, including lobby real-game sessions; Arena preview remains clearly labeled for catalog mashups.
- Named/token Cloudflare tunnel and custom-domain support (`MASHFORGE_TUNNEL_NAME`, `MASHFORGE_TUNNEL_TOKEN`, `MASHFORGE_CLOUDFLARED_ARGS`, `MASHFORGE_PUBLIC_URL`).
- API rate limiting and per-IP WebSocket connection cap.
- Human lobby membership and host restored after server restart; player connection state tracked.
- Windows NSIS installer and portable build; `data/seed/**` included in the packaged app.
- Documentation: `docs/FEATURE-AUDIT.md`, `docs/RELEASE-CANDIDATE.md`, this changelog.

### Fixed

- Electron startup crash from a duplicate `host` declaration in `startBundledServer()`.
- Manual game configuration now preserves `executablePath`, `modsDir`, and `steamAppId` through library merging.
- Packaged app now includes the full 72-mashup catalog and 50-game seed instead of falling back to the tiny built-in seed.

### Changed

- PlayFlow distinguishes real game launches from the built-in Arena preview and reports blocked game integrations instead of silently falling back.
- Create page now leads with real project creation while keeping external coding-agent instructions and drafts.
- About page accurately describes real adapters, AI providers, and Arena preview boundaries.

### Verification

- `npx tsc --noEmit` — pass
- `npm run test:server` — 19/19
- `npm run test:arena` — 18/18
- `npm run build` — pass
- `npm run test:e2e` — 46/46
- Public HTTPS online smoke — 7/7
- Packaged app, NSIS installer, installed app, and uninstall/data preservation — verified
