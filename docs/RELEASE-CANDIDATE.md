# MashForge 1.4.1 — release candidate (provider expansion)

> **1.4.1 provider status:** **Capy, DeepAI Code, FreeCode, and Freebuff are ACCEPTED** with real execution evidence (three real tasks each, rollback, cancellation, recovery, and a common benchmark). Capy acceptance used real device-mode execution with the free `particle/particle-1` model because the organization has no Capy credits or plan; cloud mode remains implemented and mock-tested but was not exercised against the live service. All four providers reached ACCEPTED, so **1.4.1 is approved as a release candidate for the provider expansion**. No acceptance criterion was weakened. See [docs/PROVIDERS.md](PROVIDERS.md) and [audits/results/1.4.1/provider-status.json](../audits/results/1.4.1/provider-status.json).
>
> **1.4.0 audit status:** The 1.4.0 certification remains **BLOCKED**. Audits 2, 3, 8, and 9 pass with real evidence; Audit 1 (Family Beta Readiness) remains blocked on the checks that require a separate physical Windows PC and two-device collaboration evidence. Coverage is 5 audits / 63 checks: **54 passed, 0 failed, 9 blocked, 0 not tested**. **Family Beta is not ready** (`familyBetaReady: false`). See [audits/results/1.4.0/certification.md](../audits/results/1.4.0/certification.md) and [audits/README.md](../audits/README.md). The 1.4.1 provider expansion does not change audit requirements.

## Artifacts

Built with `npm run electron:build` (electron-builder 26.18.0, Electron 45.8.2, Windows x64):

| Artifact | Path | Size (bytes) | SHA-256 |
| --- | --- | ---: | --- |
| Windows installer | `release/MashForge-Setup-1.4.1.exe` | 158,359,806 | `126689D95A1F8BF774705EDF442435FECE6E09AA1AF7463B6454776505309FC0` |
| Portable app | `release/MashForge-Portable-1.4.1.exe` | 145,579,517 | `C73ADE0A088E63DBC639341F443788F9C97F718DDE1179AEC1F799411152D421` |
| Unpacked app | `release/win-unpacked/MashForge.exe` | 250,922,496 | `61AEB25D7AE372C5EF34431A2E84A8C6CC1A8764F7CC1B932C813060829D50A2` |

All three artifacts are **unsigned** (no code-signing certificate configured), so Windows SmartScreen may warn. The 1.4.0 and earlier installers, portable builds, and unpacked apps remain in `release/` as a recovery path.

## Installation

1. Run `release/MashForge-Setup-1.4.1.exe`.
2. Choose an install folder (default is a per-user location) and finish the wizard.
3. Launch **MashForge** from the desktop or Start Menu shortcut.
4. The app starts its bundled backend on an ephemeral localhost port and loads the full 72-mashup catalog from the packaged `data/seed` files.

Silent install used for verification:

```powershell
Start-Process -FilePath "C:\path\to\MashForge-Setup-1.4.1.exe" -ArgumentList "/S","/D=C:\path\to\mashforge-installed" -Wait
```

When passing `/D=` from a script, use a Windows path with backslashes (for example `/D=C:\Users\me\mashforge-installed`); forward slashes are parsed as NSIS switches and mangle the install path.

## Data, migration, and uninstall

- User data lives in `%APPDATA%\MashForge\data\`:
  - `mashforge-db.json` — profiles, settings, installs, friends/DMs, local mashups, lobby snapshots, mod projects, mod installs, AI providers, agent runs, external agents, per-project agent assignments, default agent, extra Steam/Epic folders, launcher state, catalog listings, collaboration sessions, orchestrations, library favorites/workspace state, 1.3 Agent Bridge tasks/imports, verification reports, project metadata/history/release artifacts, and 1.4 authentication records (`authByProfile`, `authSessions`).
  - `projects/<profileId>/<projectId>/` — real mod project files, `.mashforge/history/` snapshots, and `.mashforge/agents/<runId>/` contract audit copies.
  - `uploads/<profileId>/<uploadId>/` — local upload staging; removed on commit/discard or server cleanup.
  - `mod-backups/<profileId>/<installId>/` — backups of files/folders replaced by real mod installs.
  - `mod-catalog/` — published catalog archives and metadata.
  - `orchestrations/` — isolated multi-agent task work copies and merge snapshots.
  - `agent-bridge/` — Copy to Agent task packages and import staging.
  - `installs/<profileId>/<slug>/` — staged catalog recipe installs.
- **1.4.0 → 1.4.1 compatibility** — the 1.4.1 provider expansion adds optional fields to external agents and does not change the database schema, project files, snapshots, auth records, or existing agent records. Existing 1.4.0 data remains readable; no destructive migration or reset is performed.
- **1.3.0 → 1.4.0 migration** was tested against a real 1.3.0 data directory: 7 profiles, 1 project, 9 project files, settings, and AI settings were preserved; the project tree on disk was unchanged; auth records were initialized for the migrated profile. Evidence: `audits/results/1.4.0/evidence/migration-evidence.json` and `migration-log.txt`.
- **Installer upgrade** from 1.3.0 to 1.4.0 succeeded, reported version `1.4.0`, preserved the profile, project, and settings, and launched with preload `appVersion: "1.4.0"` and `/api/health` version `1.4.0`.
- **Uninstall/reinstall** removed the installed executable and `mashforge://` protocol key while preserving `%APPDATA%\MashForge\data`; reinstall and clean install both launched with the preserved data; clean uninstall removed the executable and protocol key while preserving data. Evidence: `audits/results/1.4.0/evidence/installer/results.json`, `installer-log.txt`, and `launch-*.png`.
- **Original reference app preservation**: reference app executable SHA-256 `60226DFC93B6919DDE54AA38A74D88127D543E20628C823F14F9BEA934AAB1B2` and the `%APPDATA%\<reference app>` file count were unchanged before and after the installer tests. The real `%APPDATA%\MashForge\data\mashforge-db.json` was restored to its original hash `BED433D68DEFFF39F21FF532646C773D65B20C1CED1BC677262ED6EA70C2A6B9` after the tests, and `HKCU\Software\Classes\mashforge` was absent at the end.

## What changed in 1.4.1

- **Universal Agent Harness provider set** — priority-ordered Capy (official API), DeepAI Code (CLI), FreeCode (desktop automation), and Freebuff (interactive CLI), with integration labels, provider status pills, connection tests, model selection, acceptance recording, and Copy to Agent actions. Existing built-in, OpenCode, Claude Code, Codex, Aider, Continue, Cline, Roo Code, and custom agents remain supported.
- **Capy official API** — `CAPY_API_KEY` bearer authentication, `/models` discovery, cloud Copy to Agent package upload and message attachment, SSE streaming with LF/CRLF/CR frames, comments, `retry`, `Last-Event-ID` reconnects, `done`/`error` handling, paginated messages and attachments, returned archive import through Agent Bridge, device mode (`CAPY_DEVICE_ID` + `CAPY_PROJECT_ID` linked workspace), and thread interruption. Errors parse Capy `_tag` payloads, include rate-limit retry hints, and redact the API key. Imports prefer `mashforge-return.zip`, stop automatic import on conflicts for manual review, do not auto-accept executable or suspicious files, and complete without changes for unchanged archives. Credential rotation/removal resets the connection test and acceptance record. **Status: ACCEPTED** with real device-mode evidence (three real coding tasks, rollback, failure recovery, cancellation, and common benchmark). Cloud mode remains implemented and mock-tested but was not exercised against the live service because the organization has no Capy credits or plan.
- **DeepAI Code CLI** — detection, executable hash approval, `deepai chat -p ... --output-format stream-json`, `--model`, shell-permission mode mapping (`accept-edits` → `auto`), stream-json step parsing, Electron asar shim resolution, snapshots, diff review, rollback, cancellation, and failure recovery. **Status: ACCEPTED** with real evidence.
- **FreeCode Desktop automation** — isolated `FREECODE_HOME` with copied sign-in state, project injection into the recent-project index, `window.localFreecode` preload API calls to create a chat, send the task with full approval mode, poll the turn snapshot, and record tool steps; snapshots, diff review, rollback, cancellation, and recovery. **Status: ACCEPTED** with real evidence.
- **Freebuff interactive CLI** — detection, executable hash approval, `freebuff doctor` connection test, interactive prompt driving with piped stdin, completion detection when the coding-task prompt returns, process-tree cleanup, snapshots, diff review, rollback, cancellation, and recovery. **Status: ACCEPTED** with real evidence.
- **Acceptance and benchmark evidence** — `audits/results/1.4.1/provider-status.json`, `audits/results/1.4.1/evidence/capy/acceptance.json`, `audits/results/1.4.1/evidence/deepai-code/acceptance.json`, `audits/results/1.4.1/evidence/freecode/acceptance.json`, `audits/results/1.4.1/evidence/freebuff/acceptance.json`, and `audits/results/1.4.1/evidence/common-benchmark.json`.
- **Version** — `1.4.1` in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.
- **Docs** — `docs/PROVIDERS.md` added; `README.md`, `CHANGELOG.md`, `docs/CONTRACT.md`, `docs/AUTHENTICATION.md`, `docs/AGENT-BRIDGE.md`, and `docs/FEATURE-AUDIT.md` updated.

## What changed in 1.4.0

- **Network authentication** — scrypt password hashing, opaque bearer session tokens stored hashed, 30-day sessions, login lockout, session listing/revocation, password changes, loopback-only legacy profile claim, `Authorization: Bearer` on API routes, and `Sec-WebSocket-Protocol: mashforge, <token>` on WebSocket connections. Local-only endpoints reject forwarded/tunneled requests, cross-site browser requests, and non-loopback origins; CORS is restricted to same-origin, local dev, and configured public origins. The client-supplied `x-profile-id` header is no longer accepted as identity. See [docs/AUTHENTICATION.md](AUTHENTICATION.md).
- **Verification observation and evidence** — `observeLaunch` observes the launched game process/window on Windows; if observation was requested and no process is seen, launch is `blocked`; manual `passed` verification requires evidence. See [docs/VERIFICATION.md](VERIFICATION.md).
- **Witcher 3 adapter fix** — `mods.settings` resolves the actual OneDrive Documents location (`Documents\The Witcher 3\mods.settings`) with explicit override support and writes `Enabled=true`/`Enabled=false` matching the game format.
- **Audit framework and certification** — Audits 1–9 checklists, release gates, schemas, generated procedures, CLI, tests, and the 1.4.0 certification. Audits 2, 3, 8, and 9 pass; Audit 1 remains blocked on second-device/two-device checks.
- **Version** — `1.4.0` in `package.json`, `package-lock.json`, `server/fallbackSeed.ts`, Settings About, and Electron preload fallback.
- **Docs** — `docs/AUTHENTICATION.md`, updated `docs/VERIFICATION.md`, `README.md`, `CHANGELOG.md`, `electron/README.md`, and `audits/README.md`.

## Security and recovery hardening

- **Local-only endpoints** — `/api/auth/local-claim` and passwordless profile creation reject non-loopback requests, forwarded/tunneled headers, cross-site browser requests, and non-loopback origins. Session metadata uses a proxy-aware `clientAddress` only when a public URL or `MASHFORGE_TRUST_PROXY=1` is configured.
- **CORS and WebSocket auth** — CORS is allowlisted to same-origin, local dev origins, and the configured public URL; disallowed origins receive `403 ORIGIN_NOT_ALLOWED`. WebSocket authentication uses `Sec-WebSocket-Protocol: mashforge, <token>`; query-string tokens are rejected.
- **Archive and path safety** — ZIP imports enforce declared-size, compression-ratio, and actual-size limits; relative paths reject null bytes, drive letters, UNC paths, `..`, and Windows reserved names; `safeJoin` rejects symlink/junction escapes by resolving the nearest existing ancestor against the real root. Agent Bridge, uploads, mods, catalog, installs, and collaboration use the hardened helpers.
- **Agent command safety** — npm `.cmd` shims resolve to direct `node`/`.exe` execution; unknown batch agents reject quotes, newlines, and `%VARIABLE%` expansion; Steam launch requires numeric app IDs.
- **Data recovery** — corrupt database files are backed up and reported instead of silently reset; failed flushes retry; interrupted installs are marked failed on restart; uninstall recovers when a backup file is missing; duplicate installs do not stack records.
- **Online helper integrity** — `scripts/start-online.mjs` verifies the downloaded `cloudflared` SHA-256 against the GitHub release asset digest or `MASHFORGE_CLOUDFLARED_SHA256`.
- **Default permissions** — new AI profiles default `allowCommands` to `false`.

These fixes were verified by the server test suite (`server/__tests__/v14.test.ts` and existing suites) and the network authentication probe. No independent third-party penetration test was performed; this is not a guarantee that no vulnerabilities remain.

## Verification results

| Check | Result |
| --- | --- |
| `npm run typecheck` | Pass |
| `npm run test:server` | 82/82 pass (including 18 1.4.1 provider registry/Capy/DeepAI/FreeCode/Freebuff tests; 12 are Capy regression tests) |
| Capy acceptance | ACCEPTED: three real device-mode tasks through MashForge — bug fix (29.2s first run, rollback restored the original file, 19.5s rerun accepted), multi-file feature (39.0s), test/debugging (37.5s); all verified and accepted; invalid-model failure recovery left the project unchanged; cancellation interrupted the Capy thread (status `idle`) and rollback restored the project. Evidence: `audits/results/1.4.1/evidence/capy/acceptance.json`. |
| DeepAI Code acceptance | ACCEPTED: three real tasks through MashForge — bug fix (48.5s rerun after rollback verification), multi-file feature (54.5s), test/debugging (54.0s); all verified and accepted; invalid-model failure recovery left the project unchanged; cancellation succeeded. Evidence: `audits/results/1.4.1/evidence/deepai-code/acceptance.json`. |
| FreeCode acceptance | ACCEPTED: three real tasks through MashForge — bug fix (53.4s rerun after rollback verification), multi-file feature (180.7s), test/debugging (60.5s); all verified and accepted; rollback restored the original file; cancellation left the project unchanged; recovery task completed. Evidence: `audits/results/1.4.1/evidence/freecode/acceptance.json`. |
| Freebuff acceptance | ACCEPTED: three real tasks through MashForge — bug fix (20.3s rerun after rollback verification), multi-file feature (32.6s), test/debugging (27.6s); all verified and accepted; rollback restored the original file; cancellation left the project unchanged; recovery task completed. Evidence: `audits/results/1.4.1/evidence/freebuff/acceptance.json`. |
| Common benchmark | DeepAI Code completed in 44.4s, FreeCode in 135.3s, Freebuff in 29.4s, and Capy in 26.7s, each with verified files (1/1 completion, 4/4 validation checks, direct workspace writes); context handling was not separately instrumented. Capy used device mode with the free `particle/particle-1` model. Evidence: `audits/results/1.4.1/evidence/common-benchmark.json`. |
| Provider status | Capy ACCEPTED; DeepAI Code ACCEPTED; FreeCode ACCEPTED; Freebuff ACCEPTED. Evidence: `audits/results/1.4.1/provider-status.json`. |
| 1.4.1 artifacts | `MashForge-Setup-1.4.1.exe` (158,359,806 bytes, SHA-256 `126689D95A1F8BF774705EDF442435FECE6E09AA1AF7463B6454776505309FC0`), `MashForge-Portable-1.4.1.exe` (145,579,517 bytes, SHA-256 `C73ADE0A088E63DBC639341F443788F9C97F718DDE1179AEC1F799411152D421`), `win-unpacked/MashForge.exe` (250,922,496 bytes, SHA-256 `61AEB25D7AE372C5EF34431A2E84A8C6CC1A8764F7CC1B932C813060829D50A2`); all unsigned. |
| Packaged app smoke | `release/win-unpacked/MashForge.exe` and `release/MashForge-Portable-1.4.1.exe` launched with title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.1"`, health `1.4.1`, Electron preload present; portable created no install directory and left `mashforge://` unchanged; real MashForge data restored to original hash; reference app hash and `%APPDATA%\<reference app>` file count unchanged; protocol key absent at end. Evidence: `audits/results/1.4.1/evidence/packaged/results.json`. |
| Installer smoke | `MashForge-Setup-1.4.1.exe` silent install to a temp folder exited 0, installed `MashForge.exe` version `1.4.1`, registered `mashforge://`, launched with title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.1"`, health `1.4.1`; silent uninstall exited 0, removed the executable and protocol key, preserved `%APPDATA%\MashForge\data`; real data restored to original hash; reference app hash and file count unchanged. Evidence: `audits/results/1.4.1/evidence/installer/results.json`. |
| 1.4.0 regression | Existing 1.4.0 authentication, verification, Copy to Agent, ZIP import/export, workspace permissions, cancellation, multi-agent orchestration, snapshots/rollback, project data, and installer/portable tests remain in the suite and pass. |
| `npm run test:arena` | 18/18 pass |
| `npm run test:audits` | 23/23 pass |
| `npm run build` | Pass (renderer + server bundle) |
| `npm run test:e2e` | 1.4.1 rerun: 66/66 steps pass; 0 page errors; 3 expected console errors (409 from adding an existing friend, 404 from the intentionally bad invite handle, 404 from the L2 rollback fetch check) |
| Real-agent Copy to Agent | Codex CLI 0.180.0 (29.0s), OpenCode 1.19.6 (13.2s, attempt 2), Aider 0.86.2 (12.7s) each completed the package workflow against local Ollama `qwen3.5:4b`; each edited the lang file, created a proof file, `AGENT-REPORT.md`, and `mashforge-result.json`; MashForge previewed and accepted 2 files per agent. Evidence: `audits/results/1.4.0/evidence/real-agents/results.json` and run logs. |
| Real game launch and in-game verification | The Witcher 3: Wild Hunt 5.0.0.1145604: MashForge created, validated, built, and installed a WitcherScript mod, launched `witcher3.exe` with `observeLaunch: true`, observed the process, captured in-game screenshots at 45s and 50s showing the `MashForge verification mod loaded` notification, recorded manual behavior verification with evidence, and uninstalled cleanly. Evidence: `audits/results/1.4.0/evidence/game-evidence.json` and `evidence/game/`. |
| Network authentication probe | Server bound to `0.0.0.0`; unauthenticated `/api/me` and `x-profile-id`-only requests returned 401; wrong password returned 401; correct password login returned a bearer token; authenticated `/api/me` returned 200; WebSocket without token returned `UNAUTHENTICATED` on `hello`, bad token was rejected with 401, good token returned `hello`; logout revoked the session; password change invalidated the old password; LAN access at `192.168.1.183` and `192.168.1.211` required authentication. Evidence: `audits/results/1.4.0/evidence/auth-evidence.json` and `auth-probe.log`. |
| Installer upgrade/uninstall/reinstall | 1.3.0 install → launch → 1.4.0 upgrade → launch → uninstall → reinstall → launch → uninstall → clean install → launch → clean uninstall all passed; data preserved; executables and protocol key removed on uninstall. Evidence: `audits/results/1.4.0/evidence/installer/`. |
| Portable isolation | `MashForge-Portable-1.4.0.exe` launched with title `MashForge | Mashups and Mods`, preload `appVersion: "1.4.0"`, health `1.4.0`; no install directory or `mashforge://` protocol key was created; real data was restored to its original hash. The portable build still uses the shared `%APPDATA%\MashForge` data directory. Evidence: `audits/results/1.4.0/evidence/portable/results.json` and `portable-log.txt`. |
| Original reference app | Reference app executable hash and `%APPDATA%\<reference app>` file count unchanged; real MashForge data restored to original hash; protocol key absent after cleanup. |
| Release audits | Audits 2 (10/10), 3 (12/12), 8 (16/16), and 9 (13/13) pass; Audit 1 is 3 passed / 9 blocked; certification **BLOCKED**; `familyBetaReady: false`. |

## Remaining blockers and limitations

- **Capy (1.4.1)** — status **ACCEPTED** with three real device-mode tasks and a common benchmark. Real acceptance used the free `particle/particle-1` model because the organization has no Capy credits or plan. Cloud mode (package upload, returned archive import, conflict handling) remains implemented and mock-tested but was not exercised against the live service. Device mode requires `CAPY_DEVICE_ID`, `CAPY_PROJECT_ID`, and a linked folder on the paired device for a repository in the Capy project; the Capy desktop app must be running and online. Mock API tests are not real acceptance evidence.
- **FreeCode (1.4.1)** — status **ACCEPTED** with three real tasks and a common benchmark. FreeCode Desktop must be installed and signed in; MashForge automates the app through its bundled preload API in an isolated temporary FreeCode home. FreeCode may add extra files such as `package/pack.png` when it considers the resource pack incomplete; the run diff records all changes for review. Copy to Agent remains available as a fallback.
- **Freebuff (1.4.1)** — status **ACCEPTED** with three real tasks and a common benchmark. Freebuff CLI 0.2.39 is interactive-only; MashForge drives the interactive prompt with piped stdin rather than a headless `--print` mode. Authentication comes from the signed-in Freebuff CLI account, and model selection remains in the CLI's interactive `/model` command. Copy to Agent remains available as a fallback.
- **Audit 1 (Family Beta Readiness)** — 9 checks remain blocked because this environment has only one physical Windows PC: clean installation on a separate PC, game discovery/project creation on that PC, Copy to Agent workflow on that PC, real mod creation/build on that PC, safe mod installation on that PC, restoration/uninstall on that PC, two-PC collaboration, stable online connectivity, and no unresolved critical crashes/data loss/destructive operations across two devices. These require a real second physical Windows PC and two-device collaboration evidence.
- **Family Beta decision** — **not ready**. Family Beta requires Audit 1 to pass on a real second device and all mandatory 1.4.0 release audits to pass. Audit 1 is blocked, so Family Beta cannot be claimed.
- **Code signing** — release artifacts are unsigned; Windows SmartScreen may warn.
- **Portable data isolation** — the portable build runs without installation and leaves no protocol/install directory, but it uses the shared `%APPDATA%\MashForge` data directory rather than a portable-local data folder; running portable and installed builds against the same profile is not isolated.
- **Security scope** — hardening was verified by automated tests and probes; no independent third-party penetration test was performed, and this is not a guarantee that no vulnerabilities remain.
- **In-game verification scope** — in-game behavior was verified for The Witcher 3; other games were not verified in-game.
- **Real-agent scope** — compatibility was verified with Codex CLI, OpenCode, and Aider against local Ollama `qwen3.5:4b`; other agents and providers are not covered.
- **Knowledge Core** — Audits 6 and 7 are not mandatory for 1.4.0 and remain blocked because the Knowledge Core governance/regression system is not implemented in this release.

## Evidence index

- `audits/results/1.4.1/provider-status.json`
- `audits/results/1.4.1/evidence/capy/acceptance.json` and task/failure/cancellation/common-benchmark JSON files
- `audits/results/1.4.1/evidence/deepai-code/acceptance.json` and task/failure/cancellation JSON files
- `audits/results/1.4.1/evidence/freecode/acceptance.json` and task/cancellation/recovery JSON files
- `audits/results/1.4.1/evidence/freebuff/acceptance.json` and task/cancellation/recovery JSON files
- `audits/results/1.4.1/evidence/common-benchmark.json` and `common-benchmark.log`
- `audits/results/1.4.0/certification.md` / `certification.json`
- `audits/results/1.4.0/AUDIT-1.json` … `AUDIT-9.json`
- `audits/results/1.4.0/evidence/real-agents/results.json` and agent logs/return zips
- `audits/results/1.4.0/evidence/game-evidence.json` and `evidence/game/`
- `audits/results/1.4.0/evidence/auth-evidence.json` and `auth-probe.log`
- `audits/results/1.4.0/evidence/migration-evidence.json` and `migration-log.txt`
- `audits/results/1.4.0/evidence/installer/results.json`, `installer-log.txt`, and `launch-*.png`
- `audits/results/1.4.0/evidence/portable/results.json` and `portable-log.txt`
