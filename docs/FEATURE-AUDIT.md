# MashForge — feature audit

This audit compares the launch-era reference behavior documented in this repository (`README.md`, `docs/CONTRACT.md`, `server/README.md`, `electron/README.md`, `src/game/README.md`) with the MashForge implementation before and after the release-candidate restoration work.

## Evidence boundary

- The repository is not a git checkout and contains no original reference app source, installer, proprietary patching engine, or bundled AI model.
- The original reference application installed on this PC was intentionally left untouched and was not used as a source of proprietary code or game files.
- "Original reference app functionality" below means the launch-era behavior documented in this repository's contract and README: Discover, mashup pages, one-click Play install flow, Library, Create with AI, MashForge Net, voice, Arena preview, friends, settings, and the Electron shell.
- No original reference app capability is invented. Where the proprietary engine or a game-specific loader is unavailable, the gap is called out explicitly.

## Feature comparison

| Area | Documented launch-era behavior | Before this pass | After this pass | Status |
| --- | --- | --- | --- | --- |
| Discover / catalog | Featured carousel, browse by game, picks, new, multiplayer, search, filters, 72-mashup catalog | Implemented | Preserved; packaged app now includes `data/seed/**` so the installed app has the full 72-mashup catalog | Restored / verified |
| Mashup pages | Hero media, tagline, creator, required games, recipe steps, gallery, favorites, related | Implemented | Preserved | Working |
| One-click Play | Install flow with progress and launch | Always staged a recipe and launched the built-in Arena preview | Real mod projects install into the game folder with backup/restore and launch the actual game through an adapter; catalog mashups without a real project still use the clearly labeled Arena preview | Restored for supported adapters; preview clearly distinguished |
| Library | Installed items, downloads, updates, favorites, recent, storage, uninstall | Implemented for staged recipe folders | Preserved; real mod installs are managed in the project workspace with enable/disable/uninstall and restore | Working |
| Create | Pick one/two games, AI-assisted creation, drafts, publish | Generated instructions and drafts only; "agent" was a UI simulation | Real project scaffolding on disk, file editor, validate, build, install, launch, publish, export, history/rollback, archive import, and a real tool-using AI agent | Restored |
| Real mod files | Actual mod files and project structure | Placeholder recipe files only | Minecraft resource pack (`pack.mcmeta`, language overrides, generated PNG textures/icon, zip build) and Stardew Valley SMAPI C# project (manifest, csproj, ModEntry.cs, dotnet build) | Restored for supported adapters |
| Mod management | Install, remove, enable/disable, backup, restore, conflicts, dependencies | Not present | Adapter install/uninstall with backups, enable/disable, manifest validation, dependency checks, target conflict detection, export/import | Restored |
| Game detection / paths | Detect installed games | Steam/Epic/GOG/Riot/Xbox scan + demo/manual library | Preserved; per-game install path, executable path, mods folder, and Steam App ID can be configured in Settings | Restored |
| Game launch | Launch the actual game | Never launched a real game | Adapter launch: Minecraft Launcher, SMAPI, direct executable, or Steam `rungameid`; returns clear blocked reasons when no target exists | Restored for supported adapters |
| AI integration | AI-assisted creation | Instructions text + simulated terminal | Provider CRUD (OpenAI, Anthropic, Ollama, OpenAI-compatible), API key storage/masking, provider test, model selection, tool loop (list/read/write/delete files, shell commands, validate, build, finish), WebSocket progress, cancellation, run history, rollback snapshots | Restored |
| MashForge Net | Public/private lobbies, invites, chat, host controls, up to 256 players | Implemented; quick tunnel only; lobbies restored bots only | Preserved; named/token tunnel + custom domain support, human lobby membership restored after server restart, connection state tracked, API rate limiting, per-IP WebSocket cap | Hardened |
| Voice | WebRTC peer-to-peer audio, mute/deafen, mic test | STUN + optional TURN env vars | Preserved; diagnostics remain in Settings; TURN configurable; no claim of universal NAT traversal | Working with documented NAT caveat |
| Arena | Built-in playable multiplayer session | Implemented | Preserved and explicitly labeled as preview; real game launches no longer silently fall back to Arena | Working |
| Friends / DMs | Presence, requests, add by handle, DMs, invites | Implemented | Preserved | Working |
| Settings | Profile, library, downloads, voice, net, appearance, about | Implemented | Added AI & modding provider configuration, agent permissions, and per-game path configuration | Extended |
| Electron shell | Frameless window, controls, deep links, bundled backend | Implemented; post-rebrand runtime had a duplicate `host` declaration bug | Fixed; local, remote-server, LAN-host, packaged, and installed modes verified | Restored / verified |
| Packaging | Windows installer + portable | `electron-builder` not installed; seed data not packaged | `electron-builder` installed; NSIS installer and portable built; seed data included; installer and installed app smoke-tested; clean uninstall preserves user data | Restored / verified |

## Features that remain unsupported or partial

| Item | Why | What MashForge does instead |
| --- | --- | --- |
| The reference app's proprietary game-patching engine | Not present in the repository and not legally/technically available | Clean-room adapter architecture with reversible file installs and backups |
| Bundled AI model | No model is bundled | Configurable providers; local Ollama/LM Studio endpoints supported |
| Real mod creation for Skyrim, GTA V, Cyberpunk 2077, Baldur's Gate 3, Portal 2, Left 4 Dead 2, Elden Ring, Terraria, etc. | Each needs a game-specific loader/SDK/format (ESP/ESM, RPF, WolvenKit `.archive`, `.pak`, VPK, BSP, etc.) | Compatibility status explains the missing integration; imported mod archives can be installed through the generic overlay adapter when the game loads files from that folder |
| Stardew Valley build on a PC without .NET 6 SDK or SMAPI | External toolchain/game dependency | Scaffold and validation work; build reports the exact missing requirement |
| Real game multiplayer synchronization | Game-specific networking/SDK | MashForge Net launches the real game for each player and keeps lobby chat/voice; in-game multiplayer is handled by the game itself |
| Real cross-state NAT/voice test from a second physical PC | No second PC/network available in this environment | Verified through a public Cloudflare HTTPS tunnel with a separate guest browser context and fake media devices; TURN env vars documented for strict NAT |
| Code signing | No certificate configured | Unsigned installer/portable; Windows SmartScreen may warn |

## Priority order used

- **P0** — Audit documented reference behavior vs. current MashForge; identify placeholders and missing systems. Done in this document.
- **P1** — Real mod creation, editing, validation, build, install, enable/disable, backup/restore, import, export, launch. Done for Minecraft Java resource packs and Stardew Valley SMAPI; generic overlay for imported archives.
- **P2** — AI provider configuration and tool-using coding agent with history/rollback. Done.
- **P3** — Online multiplayer hardening: named/token tunnels, custom domain, rate limiting, WS cap, human lobby restore after restart, connection state. Done; TURN remains configurable.
- **P4** — Connect real mod projects to Play and lobby start; keep Arena clearly labeled. Done.
- **P5** — Regression tests, packaged Electron, NSIS installer, installed-app smoke test, uninstall/data preservation. Done; see `docs/RELEASE-CANDIDATE.md`.

## 1.1.0 addendum — Original reference app upload audit and new systems

### Original reference app upload implementation (read-only audit)

The installed reference app was inspected read-only by extracting `%LOCALAPPDATA%\Programs\<reference app>\resources\app.asar` to a scratch copy under `~/.capy/work/reference-audit/app`. The installed app and `%APPDATA%\<reference app>` were not modified.

Findings from the bundled desktop code (`dist/main.bundle.mjs`, `pc-uploads.js`, preload):

- The desktop agent exposed an `upload_from_pc` tool that validated local Windows paths and classified release/screenshot file types with size limits (release 50 GB, image 15 MB, video 100 MB).
- Uploads required an explicit user **Allow / Don't allow** decision before reading local files.
- Transfers were chunked with progress, retry, and SHA-256 verification, using direct upload tools `start_upload`, `upload_part_urls`, and `finish_upload`.
- IPC channels included `mods:pc-upload-look`, `mods:pc-upload-allow`, `mods:pc-upload-decline`, `mods:pc-upload-stop`, `mods:pc-upload-list`, and state pushes on `mods:pc-uploads`; preload exposed `pcUploads` and `agentRuns` (Claude Code/Codex), and a `steamLibrary` IPC surface.
- The original reference app upload button UI lived in the remote web app and was not bundled in `app.asar`.

MashForge 1.1 implements the same user-facing safety principles locally rather than copying the reference app's proprietary remote-upload service:

| Reference behavior | MashForge 1.1 equivalent |
| --- | --- |
| Validate local paths and file types | Upload inspection validates file names, archive entries, sizes, and supported formats before commit |
| Explicit Allow / Don't allow | Nothing is committed until the user presses **Import**; the preview lists entries, warnings, duplicates, and safe fallback |
| Chunked upload with progress/retry/SHA-256 | Local XHR upload progress, SHA-256 hashing, duplicate detection, and staging under `<dataDir>/uploads/<profileId>/<uploadId>` |
| Release/screenshot upload to a service | Local-only mod/project import; no game files are sent to an online service |
| Agent upload tool | Project workspace **Upload files** and the Upload page; uploaded executables/scripts are stored but never executed automatically |

### 1.1 feature status

| Area | 1.1 implementation | Status |
| --- | --- | --- |
| Unified game library | `/games` merges Steam, Epic, GOG, Riot, Xbox, manual, demo, and catalog games with launcher panels and compatibility | Implemented and E2E-tested |
| Steam discovery | `server/launchers/steam.ts` reads `libraryfolders.vdf` and `appmanifest_*.acf` across libraries/drives; missing installs marked; manual libraries; read-only | Implemented and tested against a real Steam install plus fixtures |
| Epic discovery | `server/launchers/epic.ts` reads local `.item` manifests; missing/incomplete installs marked; manual manifest folders | Implemented and tested with fixtures; Epic is not installed on this PC |
| Upload/import | `server/uploads.ts` + `/upload`: preview, duplicates, executable warnings, safe fallback, new project, add-to-project with snapshot | Implemented and E2E-tested |
| Bring your own agent | `server/agents/`: OpenCode, Claude Code, Codex, Aider, Continue, Cline, Roo Code, custom; detection, capabilities, approval, integrity, snapshot, review/rollback | Implemented; Codex CLI installed and validated end-to-end with local Ollama |
| Shared instruction contract | 10-section contract rendered into 8 instruction styles; built-in and external agents use the same contract | Implemented and tested |
| Real-game validation | Minecraft resource pack create/edit/validate/build/install/launch/uninstall with a temporary `.minecraft` and fake launcher; real Ollama built-in run; real Codex run through MashForge | Verified as far as this PC allows; see caveats below |
| Regression tests | 27 server tests, 18 arena tests, 51 E2E steps | Passing |
| Windows packaging | NSIS installer + portable 1.1.0 | Built and smoke-tested; see `docs/RELEASE-CANDIDATE.md` |

### 1.1 caveats and unsupported items

| Item | Why | What MashForge does instead |
| --- | --- | --- |
| Real Minecraft/Stardew launch on this PC | Minecraft is not installed (`%APPDATA%\.minecraft` absent); `dotnet` and Stardew/SMAPI are absent | Real project files, validation, build, install/backup/restore, and launch pipeline are tested with a temporary `.minecraft` and fake launcher; real game launch remains unverified here |
| Epic Games Launcher installed | Epic is not installed on this PC; its manifest folder is empty | Manifest parsing, missing-install detection, and manual manifest folders are covered by tests |
| External agents other than Codex | Only Codex CLI 0.180.0 is installed on this PC | Definitions, detection, capabilities, and generic external-agent execution are tested with fake agents; other CLIs are not claimed as tested |
| Codex default sandbox on Windows | Codex may fall back to a read-only sandbox on Windows when `--sandbox workspace-write` is used | Default args use `--sandbox workspace-write --skip-git-repo-check`; users can adjust args for isolated projects. The real Codex validation used `--dangerously-bypass-approvals-and-sandbox` with local Ollama in a temporary project |
| Bundled AI model | No model is bundled | Configurable providers; local Ollama was used for real validation |
| Real third-party game patching | Proprietary loaders/formats are unavailable | Compatibility status explains the gap; generic overlay imports only where the game loads files from that folder |
| Physical second-device online test | No second physical PC/network available | 1.0 online tunnel tests remain the latest online verification; 1.1 did not rerun the tunnel |
| Code signing | No certificate configured | Unsigned installer/portable; SmartScreen may warn |

## 1.2.0 addendum — universal modding ecosystem

MashForge 1.2 expands the 1.1 foundation into a multi-game modding workspace while preserving 1.1 data, online systems, installer identity, `mashforge://`, and the original reference app installation. The original reference app and `%APPDATA%\<reference app>` were not modified.

### 1.2 feature status

| Area | 1.2 implementation | Status |
| --- | --- | --- |
| Game adapters | `bethesda-data` (Skyrim SE, Fallout 4), `witcher3-mods`, `cyberpunk2077`, `bg3-pak`, `bepinex-plugins`, `gmod-addon`, `gta5-scripts`, `terraria-tmodloader`, `unsupported-content-restricted`, plus Minecraft, Stardew Valley, and generic overlay | Implemented and covered by server tests; real Skyrim SE and Witcher 3 install/uninstall validated against actual game folders |
| Support-level honesty | Capability matrix exposes `full`, `partial`, `import-export`, `unsupported` with requirements and support notes | Implemented; UI shows support pills and Game Workspace explains limits |
| Mod Manager | `/mods`: status, dependencies and graph, duplicates, conflicts, load order, conflict resolution, enable/disable, uninstall | Implemented and E2E-tested |
| Multi-Agent orchestration | `/multi-agent`: isolated task copies, per-task external agents, auto-split/custom tasks, diff review, merge/conflict/rollback/retry/cancel | Implemented and E2E-tested; real two-agent Codex-backed orchestration validated |
| Mod Catalog | `/mod-catalog`: publish, search/filter/sort, SHA-256-verified download, favorites, history, install, unpublish, delete | Implemented and E2E-tested; real publish/download/install validated |
| Collaboration | Project **Collaborate** tab: roles, invites, proposals, approval before apply, snapshot before apply, sync, collaborator project read | Implemented and E2E-tested (host + guest profiles on one server) |
| Game Workspace | `/games/:slug`: compatibility, support level, install path, projects, mod status, load order, quick actions | Implemented and E2E-tested |
| Unified library/UI | Favorites, support filters, workspace views, network diagnostics, new sidebar entries, 1.2 styles | Implemented and E2E-tested |
| Regression tests | 38 server tests, 18 arena tests, 56 E2E steps | Passing |
| Windows packaging | NSIS installer + portable 1.2.0; uninstall removes `mashforge://` registry; data preserved | Built and smoke-tested; 1.1.0 → 1.2.0 upgrade, uninstall, reinstall validated |

### 1.2 real-world validation

| Check | Result |
| --- | --- |
| Real Steam scan | 17 installed games detected read-only, including Skyrim Special Edition and The Witcher 3 |
| Real Skyrim SE adapter | Installed a loose file and `.esp` into the actual `Data` folder, verified `plugins.txt` enable/disable, uninstalled, and confirmed `plugins.txt` restored to its original content and no validation files remained |
| Real Witcher 3 adapter | Installed `mod<slug>` into the actual `Mods` folder, verified `mods.settings` enable/disable, uninstalled, and confirmed the folder/section were removed without touching existing mods |
| Real Ollama provider | `qwen3.5:4b` provider test returned OK; built-in agent run edited a Minecraft project; validation and build passed |
| Backup/rollback | Deliberately corrupted project JSON failed validation; rolling back to the pre-run snapshot restored valid content |
| Real Codex CLI | Codex CLI 0.180.0 approved, tested, and run through Agent Manager with local Ollama; created a file; rejecting the run rolled it back |
| Multiple external agents | Two Codex-backed agent definitions completed independent orchestration tasks in isolated copies and merged both files |
| Online catalog | Published a project, searched it as another profile, downloaded with matching SHA-256, and installed it as a new project |
| Packaged app | `win-unpacked` and portable 1.2.0: title, preload `appVersion: "1.2.0"`, health `1.2.0`, 12 adapters, 17 real Steam games, 1.2 routes rendered |
| Installer | 1.1.0 silent install → 1.2.0 upgrade; file version `1.2.0`; data hash unchanged; installed launch preserved profiles; uninstall removed app and protocol registry; data preserved; reinstall and second uninstall preserved data |

### 1.2 caveats and unsupported items

| Item | Why | What MashForge does instead |
| --- | --- | --- |
| Real game launches for Skyrim/Witcher/Cyberpunk/BG3/etc. | Launching the actual games was not performed during 1.2 validation; Minecraft/Stardew are not installed on this PC | Adapter install/uninstall/load-order is validated against real Skyrim SE and Witcher 3 folders; launch uses the configured executable or Steam App ID and reports blocked reasons when unavailable |
| Native mod authoring for Bethesda/Witcher/Cyberpunk/BG3/GTA/Terraria | Binary ESP/ESM/ESL, WitcherScript/REDkit, WolvenKit archives, BG3 `.pak`, RPF, and `.tmod` authoring are game-specific toolchains | Adapters install and manage existing mod files with backups, enable/disable, conflicts, and load order; creation is scaffold-only or import-export |
| Content-restricted games (Counter-Strike 2) | MashForge does not patch or bypass content restrictions | Explicit `unsupported` adapter blocks install/import with an explanation |
| Real second physical device collaboration | No second physical PC/network available | Collaboration is validated with two profiles/browser contexts on one server; LAN/online transport remains available from 1.1 |
| Persistent hosting/TURN credentials | No custom domain/tunnel credentials or TURN server configured | Quick tunnel and TURN env-var wiring remain implemented; not re-verified with external credentials in 1.2 |
| External agents other than Codex | Only Codex CLI 0.180.0 is installed on this PC | Other agent definitions/detection/execution are covered by fake-agent tests; not claimed as real-world tested |
| Bundled AI model | No model is bundled | Configurable providers; local Ollama `qwen3.5:4b` used for real validation |
| Code signing | No certificate configured | Unsigned installer/portable; SmartScreen may warn |

## 1.3.0 addendum — agent-independent modding workspace

### 1.3 feature status

| Feature | Implementation | Status |
| --- | --- | --- |
| Copy to Agent / Agent Bridge | Portable packages (`complete`, `instructions-only`, `selected`), zip export, regenerate, import preview, change/rename/delete/conflict detection, executable/suspicious flags, selective accept/reject, snapshot, rollback, report/result parsing | Implemented; server tests + E2E section L; real-agent validation recorded in `docs/RELEASE-CANDIDATE.md` |
| Specialized roles | Researcher, Designer, Developer, Tester, Reviewer; provider-independent; available in Copy to Agent, built-in AI runs, and orchestration | Implemented; server tests + E2E |
| Real creation templates | Explicit templates per adapter with creation level, files, build requirements, install method, validation, limitations, required tools | Implemented; server tests + E2E; documented in `docs/TEMPLATES.md` |
| Project lifecycle metadata | Version/changelog/tags/gameVersion/loader/license/sourceUrl/compatibility/buildConfig/dependencies; lifecycle history; release artifacts with SHA-256; reproducible file-based builds | Implemented; server tests + E2E |
| Verification workflow | Structure/dependencies/build/integrity/install/preserve/launch/behavior/uninstall stages; manual records; honest overall status and explicit flags; report history | Implemented; server tests + E2E; documented in `docs/VERIFICATION.md` |
| Provider upgrades | LM Studio, model discovery, context/timeout/retry/workspace access, explicit fallback, classified errors/suggestions, Copy to Agent fallback | Implemented; server tests + E2E; local Ollama used for real validation |
| Catalog metadata/verification | Source URL, license, release notes, verified badge, archive SHA-256 verify, version metadata | Implemented; server tests + E2E |
| UI integration | `/agent-bridge`, Copy to Agent/Verify tabs, template cards, metadata modal, lifecycle/snapshots, artifact downloads, role selector, provider error/fallback UI, catalog fields, verification pills | Implemented; E2E section L |
| Regression tests | 46 server tests, 18 arena tests, 66 E2E steps | Passing |
| Windows packaging | NSIS installer + portable 1.3.0; 1.2.0 artifacts preserved | Built and smoke-tested; installer clean install/upgrade/uninstall/reinstall validated (see `docs/RELEASE-CANDIDATE.md`) |

### 1.3 real-world validation

| Check | Result |
| --- | --- |
| Real-agent Copy to Agent: Codex CLI 0.180.0 | Exit 0 in 52s; edited `en_us.json`, created proof/report/result, import preview parsed summary, accepted 2 files; UTF-16LE report/result decoded after Agent Bridge fix |
| Real-agent Copy to Agent: OpenCode 1.19.6 | Exit 0 in 46s; edited `en_us.json`, created proof/report/result, import preview parsed summary, accepted 2 files |
| Real-agent Copy to Agent: Aider 0.86.2 | Exit 0 in 14s; edited `en_us.json`, created proof/report/result, import preview parsed summary, accepted 2 files |
| Local model | Ollama `qwen3.5:4b`; no paid hosted subscription used |
| Packaged app / portable | `win-unpacked` and portable 1.3.0: title, preload `appVersion: "1.3.0"`, health `1.3.0`, 12 adapters/15 templates, `/agent-bridge` and other routes rendered, no smoke-script errors |
| Installer | 1.2.0 silent install → 1.3.0 upgrade exit 0; exe version `1.3.0`; data hash unchanged by install; installed launch preserved profile; uninstall removed app files/dir and protocol key while preserving data/profile; reinstall and second uninstall preserved data; clean 1.3.0 install/launch/uninstall passed; protocol registered at install and removed on uninstall; original reference app hash/file count unchanged |

### 1.3 caveats and unsupported items

| Item | Why | What MashForge does instead |
| --- | --- | --- |
| In-game behavior verification | MashForge cannot observe the game automatically | Verification reports `inGameVerified: false` and `partial` until a person records manual verification; never claims a mod works because files installed |
| Native authoring for Bethesda/Witcher/Cyberpunk/BG3/GTA/Terraria | Binary ESP/ESM/ESL, WitcherScript/REDkit, WolvenKit archives, LSPK `.pak`, RPF, and `.tmod` authoring are game-specific toolchains | Templates are honest `scaffold`/`source-project`/`import-only`; BG3 source projects require a `.pak` for install; docs list exact limitations |
| Real game launches for Skyrim/Witcher/Cyberpunk/BG3/etc. | Launching the actual games was not performed during 1.3 validation; Minecraft/Stardew are not installed on this PC | Launch stage reports blocked/not-tested honestly; adapter install/uninstall is validated against real Skyrim SE and Witcher 3 folders |
| External agents other than Codex CLI, OpenCode, Aider | 1.3 validation covered Codex CLI, OpenCode, and Aider; 1.4.1 added real DeepAI Code, FreeCode, and Freebuff acceptance; other CLIs remain covered by fake-agent tests | Copy to Agent requires no special agent installation; direct integrations remain optional and independent |
| Bundled AI model | No model is bundled | Local Ollama/LM Studio providers are first-class; no silent paid-provider fallback |
| Code signing | No certificate configured | Unsigned installer/portable; SmartScreen may warn |
| Real second physical device collaboration | No second physical PC/network available | Collaboration is validated with two profiles/browser contexts on one server |

## 1.4.0 addendum — network authentication, verification evidence, and release audits

### 1.4 feature status

| Feature | Implementation | Status |
| --- | --- | --- |
| Network authentication | scrypt password hashing, opaque bearer session tokens stored hashed, 30-day sessions, login lockout, session listing/revocation, password changes, loopback-only legacy profile claim, `Authorization: Bearer` on API routes, `Sec-WebSocket-Protocol: mashforge, <token>` on WebSocket connections, and local-only endpoint/CORS hardening | Implemented; `server/__tests__/v14.test.ts` + live probe evidence in `audits/results/1.4.0/evidence/auth-evidence.json`; documented in `docs/AUTHENTICATION.md` |
| Verification launch observation | `observeLaunch` observes the launched game process/window on Windows; requested-but-unobserved launch is `blocked`; manual `passed` requires evidence | Implemented; `server/__tests__/v14.test.ts` + real Witcher 3 verification evidence |
| Witcher 3 adapter | Resolves OneDrive Documents `mods.settings` with explicit override; writes `Enabled=true`/`Enabled=false` | Implemented; tests in `server/__tests__/v14.test.ts`; real install/uninstall verified |
| Release audits | Audits 1–9 checklists, gates, schemas, procedures, CLI, tests, evidence ingestion, certification | Audits 2, 3, 8, 9 pass; Audit 1 blocked on real second-device/two-device checks; 1.4.0 certification **BLOCKED**, `familyBetaReady: false` |
| Windows packaging | NSIS installer + portable 1.4.0; 1.3.0 and earlier artifacts preserved | Built; upgrade/uninstall/reinstall/clean-install/data-preservation/reference-app preservation validated |

### 1.4 real-world validation

| Check | Result |
| --- | --- |
| Real-agent Copy to Agent: Codex CLI 0.180.0 | Exit 0 in 34.9s against local Ollama `qwen3.5:4b`; edited `en_us.json`, created proof/report/result; import accepted 2 files |
| Real-agent Copy to Agent: OpenCode 1.19.6 | Exit 0 in 51.0s against local Ollama `qwen3.5:4b`; edited `en_us.json`, created proof/report/result; import accepted 2 files |
| Real-agent Copy to Agent: Aider 0.86.2 | Exit 0 in 20.7s against local Ollama `qwen3.5:4b`; edited `en_us.json`, created proof/report/result; import accepted 2 files |
| Real game: The Witcher 3 5.0.0.1145604 | MashForge created, validated, built, and installed a WitcherScript mod; launch observed; in-game notification captured at 45s and 50s; manual behavior verification recorded with evidence; clean uninstall |
| Network authentication probe | Unauthenticated and `x-profile-id`-only requests rejected; password login and bearer access work; WebSocket token validation works; logout/password changes revoke sessions; LAN access requires authentication |
| Data migration | 1.3.0 data (7 profiles, 1 project, 9 project files, settings, AI settings) preserved on 1.4.0; auth records initialized |
| Installer | 1.3.0 install → 1.4.0 upgrade → launch → uninstall → reinstall → launch → uninstall → clean install → launch → clean uninstall all passed; data preserved; executables and protocol key removed on uninstall; original reference app hash/file count unchanged |
| Release artifacts | `MashForge-Setup-1.4.0.exe`, `MashForge-Portable-1.4.0.exe`, `win-unpacked/MashForge.exe`; hashes recorded in `audits/results/1.4.0/certification.md`; unsigned |

### 1.4 caveats and remaining blockers

| Item | Why | What MashForge does instead |
| --- | --- | --- |
| Family Beta readiness | Audit 1 requires a separate physical Windows PC and two-device collaboration evidence; this environment has one PC | Audit 1 checks remain `blocked`; `familyBetaReady: false`; never claims Family Beta readiness |
| In-game verification for other games | Only The Witcher 3 was verified in-game; Skyrim SE direct/launcher launch exited immediately in this environment | Verification reports `inGameVerified: false` and `partial` until a person records manual verification for each game |
| Real-agent coverage | Verified with Codex CLI, OpenCode, and Aider against local Ollama; other agents/providers not covered | Copy to Agent remains provider-independent; limitations are recorded in the audit report |
| Code signing | No certificate configured | Unsigned installer/portable; SmartScreen may warn; recorded in Audit 8/9 |
| Knowledge Core (Audits 6/7) | Not implemented in 1.4.0 and not mandatory for 1.4.0 | Audits 6/7 remain blocked; not counted as 1.4.0 blockers |

## 1.4.1 addendum — universal Agent Harness provider expansion

### 1.4.1 provider status

| Priority | Provider | Integration | Status | Evidence |
| --- | --- | --- | --- | --- |
| 1 | Capy | Official REST API | **ACCEPTED** | Three real device-mode tasks through MashForge (bug fix, multi-file feature, test/debugging), rollback verification, failure recovery, cancellation, and common benchmark. Real acceptance used the free `particle/particle-1` model because the organization has no Capy credits or plan; cloud mode remains implemented and mock-tested but was not exercised against the live service. 12 mock regression tests cover the official API client. `audits/results/1.4.1/evidence/capy/acceptance.json` and `common-benchmark.json`. |
| 2 | DeepAI Code | Installed CLI | **ACCEPTED** | Three real tasks through MashForge (bug fix, multi-file feature, test/debugging), rollback verification, failure recovery, cancellation, and common benchmark. `audits/results/1.4.1/evidence/deepai-code/acceptance.json` and `common-benchmark.json`. |
| 3 | FreeCode | FreeCode Desktop automation | **ACCEPTED** | Three real tasks through MashForge (bug fix, multi-file feature, test/debugging), rollback verification, cancellation, recovery, and common benchmark. `audits/results/1.4.1/evidence/freecode/acceptance.json` and `common-benchmark.json`. |
| 4 | Freebuff | Interactive CLI | **ACCEPTED** | Three real tasks through MashForge (bug fix, multi-file feature, test/debugging), rollback verification, cancellation, recovery, and common benchmark. `audits/results/1.4.1/evidence/freebuff/acceptance.json` and `common-benchmark.json`. |

### 1.4.1 real-world validation

| Check | Result |
| --- | --- |
| Capy connection test | `Capy API connected: 77 model(s) available; default anthropic/claude-opus-5-5.` |
| Capy bug fix | Run `87a534c5-1049-47d9-ad74-687f1a4997f2` (rerun) completed in 19.5s; `package/scripts/score.js` fixed; `node --test package/scripts/score.test.mjs` passed; accepted. First run `753652e6-61f9-4e5e-a05e-54dcf93ca774` was rejected and rollback restored the original file. |
| Capy multi-file feature | Run `2229a540-12d6-44aa-ba6d-3850cb0af544` completed in 39.0s; `en_us.json` and `features.json` updated; verified and accepted. |
| Capy test/debugging | Run `e2ca1fd9-baaa-4b2c-ae42-1e0ec2597fd7` completed in 37.5s; `format.js` fixed and regression test added; `node --test package/scripts/format.test.mjs` passed; accepted. |
| Capy failure recovery | Invalid-model run `ae47ed09-6ef2-41fe-a5d4-e8666e91596a` failed cleanly with `ModelSelection.Rejected`; project unchanged. |
| Capy cancellation | Run `83f084b7-fa5a-4918-a5fb-228478bbc626` cancelled; Capy thread status `idle`; rollback restored the project. |
| DeepAI Code connection test | `deepai v0.3.62-beta.1`; default model responded |
| DeepAI Code bug fix | Run `99a9ffad-963d-4f28-a33c-0ef1295a16fa` completed in 48.5s; `package/scripts/score.js` fixed; `node --test package/scripts/score.test.mjs` passed; accepted. First run was rejected and rollback restored the original file. |
| DeepAI Code multi-file feature | Run `3d4aeaaa-9c13-41e5-9a71-999114a1ce09` completed in 54.5s; `en_us.json` and `features.json` updated; verified and accepted. |
| DeepAI Code test/debugging | Run `ee5659f1-acc5-4029-93df-072c30e25409` completed in 54.0s; `format.js` fixed and regression test added; `node --test package/scripts/format.test.mjs` passed; accepted. |
| DeepAI Code failure recovery | Invalid-model run `c2b16052-fd4e-4439-be10-eee1ab2ae967` failed cleanly; project unchanged. |
| DeepAI Code cancellation | Run `900840f3-2832-4121-b97b-a959c1318451` cancelled successfully. |
| FreeCode acceptance | Three real tasks through MashForge: bug fix (53.4s rerun after rollback), multi-file feature (180.7s), test/debugging (60.5s); all verified and accepted; cancellation left the project unchanged; recovery task completed. |
| Freebuff acceptance | Three real tasks through MashForge: bug fix (20.3s rerun after rollback), multi-file feature (32.6s), test/debugging (27.6s); all verified and accepted; cancellation left the project unchanged; recovery task completed. |
| Common benchmark | DeepAI Code 44.4s, FreeCode 135.3s, Freebuff 29.4s, and Capy 26.7s, each with verified files. Capy used device mode with the free `particle/particle-1` model. |
| Capy | ACCEPTED: three real device-mode tasks and common benchmark verified; 12 mock regression tests cover the official API client, but mock tests are not real acceptance evidence. Cloud mode was not exercised against the live service because the organization has no Capy credits or plan. |
| FreeCode / Freebuff | ACCEPTED: three real tasks each, rollback, cancellation, recovery, and common benchmark verified. |

### 1.4.1 caveats and remaining blockers

| Item | Why | What MashForge does instead |
| --- | --- | --- |
| Capy cloud mode | Organization has no Capy credits or plan; cloud threads need machine-time credits | Real acceptance used device mode with the free `particle/particle-1` model; cloud mode remains implemented and mock-tested. Device mode requires `CAPY_DEVICE_ID`, `CAPY_PROJECT_ID`, a linked folder on the paired device, and the Capy desktop app online. |
| FreeCode automated execution | Requires FreeCode Desktop installed and signed in; automation uses the bundled preload API in an isolated temporary `FREECODE_HOME` | Direct automation with status `ACCEPTED`; Copy to Agent remains available as a fallback |
| Freebuff automated execution | CLI 0.2.39 is interactive-only; MashForge drives the interactive prompt with piped stdin | Direct automation with status `ACCEPTED`; Copy to Agent remains available as a fallback |
| 1.4.0 audits | Audit 1 still requires a second physical device | 1.4.0 certification remains `BLOCKED`, `familyBetaReady: false`; 1.4.1 does not weaken or replace audit requirements |
