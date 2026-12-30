# MashForge

MashForge is a local-first desktop workspace for game mashups and mods: discover mashups, press **Play** once, keep everything in your **Library**, build new mods with your coding agent in **Create**, and play with friends through **MashForge Net** invite-link lobbies and voice chat — all inside one app.

MashForge 1.5.4 keeps the sleek dark **Cobalt Crimson** identity: cobalt-blue and crimson-red gradients, a distinct anvil badge mark, rounded glass panels, a horizontal top navigation with a Tools menu, one-click **Quick Play**, **Surprise me**, and **Quick lobby** actions, and cover art for all 72 games in the library. MashForge runs its own bundled local backend and starts with one built-in test mashup, **MashForge Test Lab**, for exercising online lobbies, voice, Arena, install, and publishing; no third-party backend or catalog is called at runtime. The 1.4.1 universal Agent Harness provider expansion remains intact: **Capy** (primary, official REST API), **DeepAI Code** (secondary, installed CLI), **FreeCode** (third, FreeCode Desktop automation), and **Freebuff** (fourth, interactive CLI) are **ACCEPTED** with real execution evidence; Capy acceptance used real device-mode execution with the free `particle/particle-1` model because the organization has no Capy credits or plan. The 1.4.0 network authentication, verification evidence, audit certification, and 1.3 agent-independent modding workspace remain intact.

> Independent project for personal use. Catalog metadata and media are provided for personal use. Proprietary game-patching engines, bundled AI models, and third-party game files are not included.

## What's new in 1.5.4

- **Live shared server sync & onboarding fixes** — the live shared server now serves the current `1.5.4` UI and backend (no longer serving the older `1.5.2` onboarding page that hid the network password field), and `DEFAULT_SHARED_SERVER_URL` points to `https://myspace-direct-proposal-mpeg.trycloudflare.com`.
- **Short & duplicate handle fix** — `handleize` pads short display names to at least 3 characters and lets the server auto-generate unique handles when not customized, preventing `INVALID_HANDLE` and `HANDLE_TAKEN` failures on signup.
- **Packaging** — `MashForge-Setup-1.5.4.exe`, `MashForge-Portable-1.5.4.exe`, and `release/win-unpacked/MashForge.exe`; the frozen `v1.5.3-rc` and earlier assets remain unchanged.

## What's new in 1.5.3

- **Reliability, security & two-player polish** — synchronous `app:config` IPC for accurate remote mode detection, `deeplink:ready` handshake, remote `/api/health` probing and unreachable-server recovery dialog, authenticated WebSocket upgrades with origin checks, lobby launch authorization checks, ICE restart and output-device selection for voice chat, `.bak` store recovery, graceful host shutdown with tunnel health probing, and a React error boundary.
- **Packaging** — `MashForge-Setup-1.5.3.exe`, `MashForge-Portable-1.5.3.exe`, and `release/win-unpacked/MashForge.exe`; the frozen `v1.5.2-rc` and earlier assets remain unchanged.

## What's new in 1.5.2

- **Always use the shared server** — the packaged app no longer falls back to a local-only backend when discovery fails. It uses the discovered shared server, then the built-in shared server URL, and only uses the bundled local backend when `MASHFORGE_LOCAL_ONLY=1` or in dev mode. Profiles and data are saved on the shared server.
- **Automatic server backups** — the shared host copies `mashforge-db.json` into `backups/` every minute and keeps the latest 30 copies.
- **Packaging** — `MashForge-Setup-1.5.2.exe`, `MashForge-Portable-1.5.2.exe`, and `release/1.5.2/win-unpacked/MashForge.exe`; the frozen `v1.5.1-rc` and earlier assets remain unchanged.

## What's new in 1.5.1

- **Remote onboarding cleanup** — on a remote server, the onboarding page lists existing profiles as text and tells you to sign in with your password or create a new profile, instead of showing clickable local-only profile buttons. The Settings profile switcher is hidden on remote servers.
- **Packaging** — `MashForge-Setup-1.5.1.exe`, `MashForge-Portable-1.5.1.exe`, and `release/1.5.1/win-unpacked/MashForge.exe`; the frozen `v1.5.0-rc` and earlier assets remain unchanged.

## What's new in 1.5.0

- **Automatic shared server** — the desktop app discovers the current shared MashForge server in the background from `public-server.json` and connects automatically. On the host PC it prefers the local server (`http://127.0.0.1:8787`) so local auto sign-in still works; other PCs use the public URL. No URL entry is needed.
- **Local-only override** — set `MASHFORGE_LOCAL_ONLY=1` to force the bundled local backend, or `MASHFORGE_SERVER_URL` to point at a specific server.
- **Packaging** — `MashForge-Setup-1.5.0.exe`, `MashForge-Portable-1.5.0.exe`, and `release/1.5.0/win-unpacked/MashForge.exe`; the frozen `v1.4.9-rc` and earlier assets remain unchanged.

## What's new in 1.4.9

- **Search by `@handle`** — player search now strips a leading `@` from handles, matching the add-friend field and friend requests.
- **Packaging** — `MashForge-Setup-1.4.9.exe`, `MashForge-Portable-1.4.9.exe`, and `release/1.4.9/win-unpacked/MashForge.exe`; the frozen `v1.4.8-rc` and earlier assets remain unchanged.

## What's new in 1.4.8

- **Find players** — the Friends page now searches players on the current server as you type, matching display names, handles, and friend codes. Results show whether a player is already a friend, pending, or available to add.
- **Local auto sign-in** — clicking a profile on this PC (or reloading with a saved profile) signs in automatically, even when that profile has a network password. Passwords remain required for remote/network access.
- **Clearer server mismatch guidance** — when no players are found, the Friends page explains that both players must be connected to the same MashForge server.
- **Packaging** — `MashForge-Setup-1.4.8.exe`, `MashForge-Portable-1.4.8.exe`, and `release/1.4.8/win-unpacked/MashForge.exe`; the frozen `v1.4.7-rc` and earlier assets remain unchanged.

## What's new in 1.4.7

- **Friend requests work by handle, friend code, or name** — `POST /api/friends/request` now resolves a player by handle, friend code, or unique display name instead of only by handle. Friend codes are case-insensitive and ignore spaces, hyphens, and a leading `#`; handles still accept a leading `@`. Ambiguous display names return a clear error instead of guessing.
- **Friends page** — the add-friend field accepts a handle, friend code, or name, and the sent-request toast shows the resolved player's name.
- **Packaging** — `MashForge-Setup-1.4.7.exe`, `MashForge-Portable-1.4.7.exe`, and `release/1.4.7/win-unpacked/MashForge.exe`; the frozen `v1.4.6-rc` and earlier assets remain unchanged.

## What's new in 1.4.6

- **Own backend, no third-party catalog** — MashForge runs its own bundled Node/Express + WebSocket backend and makes no runtime calls to any third-party service. Removed the 72-mashup third-party seed catalog, seeded bot profiles, bot-hosted public lobbies, seeded friend requests, and the demo social graph. Existing local databases migrate on launch: bot profiles, bot lobbies, bot friends, bot requests, and bot DMs are removed while human profiles, local mashups, projects, installs, and settings are preserved.
- **One built-in test mashup** — **MashForge Test Lab** (Minecraft: Java Edition × Skyrim Special Edition) is a local test mashup with multiplayer up to 16 players, invite links, public rooms, voice chat, the built-in Arena preview, install/uninstall, favorites, recent, and publishing flows. It ships with a locally generated cover and two gallery images.
- **Clean-start UI** — Discover, Play Together, Friends, and Create guide you to add games and create your first mashup when the catalog is empty. Quick Play, Quick lobby, and Create lobby handle an empty catalog gracefully instead of failing.
- **Packaging** — `MashForge-Setup-1.4.6.exe`, `MashForge-Portable-1.4.6.exe`, and `release/1.4.6/win-unpacked/MashForge.exe`; the frozen `v1.4.5-rc` and earlier assets remain unchanged.

## What's new in 1.4.5

- **Cobalt Crimson blue-red gradient** — cobalt `#3b82f6` and crimson `#ef4444` replace the orange accents. Primary buttons, active navigation, chips, progress bars, Quick Play, Surprise me, Quick lobby, the anvil logo, and the FORGE wordmark now use a blue-to-red gradient, with cool slate panels (`#101622`) and blue/red ambient glows.
- **Anvil brand mark** — the orange rounded-square anvil badge is now a blue-to-red gradient badge with a dark anvil and white spark; app, favicon, and Electron icons regenerated.
- **More game covers** — added 16 cover images for Steam-detected games that previously showed initials: God of War, ARC Raiders, Call of Duty, THE FINALS, Steamworks Common Redistributables, Oblivion Remastered, Marvel Rivals, ROB RUN, Game Compressor, Aimlabs, Islands of Nyne, Bloodhunt, Sekiro, KovaaK's, Hogwarts Legacy, and Lossless Scaling. All 72 games in the library now have cover art.
- **Packaging** — `MashForge-Setup-1.4.5.exe`, `MashForge-Portable-1.4.5.exe`, and `release/1.4.5/win-unpacked/MashForge.exe`; the frozen `v1.4.4-rc`, `v1.4.3-rc`, `v1.4.2-rc`, and `v1.4.1-rc` assets remain unchanged.

## What's new in 1.4.4

- **Obsidian Ember dark theme** — obsidian page (`#080a0f`), slate panels (`#11161f`), ember-orange accents (`#ff7a1a`), cool light text, rounded 10–22px surfaces, soft depth shadows, glass titlebar/TopNav/Tools menu, and subtle ember/teal ambient glows replace the light blueprint paper look.
- **Anvil brand mark** — an orange rounded-square anvil badge with a cream spark replaces the hexagon “M” mark; app, favicon, and Electron icons regenerated.
- **One-click actions** — **Quick Play** in the TopNav and Discover header, always-visible **Play now** on mashup cards, **Surprise me** on Create, **Quick lobby** on MashForge Net, and a prominent **One-click start with a random profile** on onboarding.
- **Packaging** — `MashForge-Setup-1.4.4.exe`, `MashForge-Portable-1.4.4.exe`, and `release/1.4.4/win-unpacked/MashForge.exe`; the frozen `v1.4.3-rc`, `v1.4.2-rc`, and `v1.4.1-rc` assets remain unchanged.

## What's new in 1.4.3

- **Blueprint workshop identity** — light drafting-paper canvas (`#f2ead8`), ink titlebar (`#1d2430`), ink borders, hard offset shadows, squared controls, and a blueprint grid replace the dark forge look. Mashup, lobby, and game cards are index-card style; the Tools menu is a paper toolbox panel.
- **Typography and brand** — Bahnschrift display headings, Segoe UI body text, Cascadia Mono metadata, a hexagon spark mark with an ink outline, and a two-tone MASH/FORGE wordmark.
- **Packaging** — `MashForge-Setup-1.4.3.exe`, `MashForge-Portable-1.4.3.exe`, and `release/1.4.3/win-unpacked/MashForge.exe`; the frozen `v1.4.2-rc` and `v1.4.1-rc` assets remain unchanged.

## What's new in 1.4.2

- **Workshop identity** — horizontal **TopNav** replaces the left sidebar; core tabs are Discover, My Games, My Mashups, Create, Play Together, Friends, Tools, and Settings. The Tools menu holds Upload a mod, Mod Manager, Mod Catalog, Multi-Agent, Copy to Agent, and AI Agents.
- **Brand and visual system** — new hexagon spark mark and two-tone MASH/FORGE wordmark, warm forge palette (`#12100e` page, `#1b1714` panel, `#ea580c` brand), Bahnschrift display type, Cascadia Mono metadata, squared controls, and a blueprint grid. App, favicon, and Electron icons regenerated.
- **Packaging** — `MashForge-Setup-1.4.2.exe`, `MashForge-Portable-1.4.2.exe`, and `release/1.4.2/win-unpacked/MashForge.exe`; the frozen `v1.4.1-rc` assets remain unchanged.

## What's new in 1.4.1

- **Priority-ordered provider set** — Agent Manager now lists Capy (priority 1), DeepAI Code (priority 2), FreeCode (priority 3), and Freebuff (priority 4) ahead of the existing providers, with honest integration labels (`Official API`, `Headless CLI`, `Desktop automation`, `Interactive CLI`), provider status pills, connection tests, model selection, and acceptance recording. See [docs/PROVIDERS.md](docs/PROVIDERS.md).
- **Capy official API integration** — `CAPY_API_KEY` bearer authentication, `/models` discovery, cloud Copy to Agent package upload and thread attachment, SSE streaming with LF/CRLF/CR frames, comments, `retry`, `Last-Event-ID` reconnects, `done`/`error` handling, paginated messages and attachments, returned archive import through Agent Bridge, device mode (`CAPY_DEVICE_ID` + `CAPY_PROJECT_ID` linked workspace), and thread interruption. Errors parse Capy `_tag` payloads, include rate-limit retry hints, and redact the API key; imports prefer `mashforge-return.zip`, stop automatic import on conflicts for manual review, skip executable/suspicious files, and complete unchanged archives without changes. **Status: ACCEPTED** with real device-mode evidence (three real coding tasks, rollback, failure recovery, cancellation, and common benchmark). Cloud mode remains implemented and mock-tested but was not exercised against the live service because the organization has no Capy credits or plan. Mock API tests are not counted as real acceptance.
- **DeepAI Code CLI integration** — detection of the installed DeepAI Code CLI, executable hash approval, `deepai chat -p ... --output-format stream-json`, `--model`, shell-permission mode mapping (`accept-edits` → `auto`), stream-json step parsing, Electron asar shim resolution, snapshots, diff review, rollback, cancellation, and failure recovery. **Status: ACCEPTED** — three real tasks through MashForge (bug fix, multi-file feature, test/debugging), rollback verification, failure recovery, cancellation, and a real common benchmark. Evidence: [audits/results/1.4.1/evidence/deepai-code/acceptance.json](audits/results/1.4.1/evidence/deepai-code/acceptance.json).
- **FreeCode Desktop automation** — isolated `FREECODE_HOME` with copied sign-in state, project injection into the recent-project index, `window.localFreecode` preload API calls to create a chat, send the task with full approval mode, poll the turn snapshot, and record tool steps; snapshots, diff review, rollback, cancellation, and recovery. **Status: ACCEPTED** — three real tasks through MashForge plus a real common benchmark. Evidence: [audits/results/1.4.1/evidence/freecode/acceptance.json](audits/results/1.4.1/evidence/freecode/acceptance.json).
- **Freebuff interactive CLI** — detection, executable hash approval, `freebuff doctor` connection test, interactive prompt driving with piped stdin, completion detection when the coding-task prompt returns, process-tree cleanup, snapshots, diff review, rollback, cancellation, and recovery. **Status: ACCEPTED** — three real tasks through MashForge plus a real common benchmark. Evidence: [audits/results/1.4.1/evidence/freebuff/acceptance.json](audits/results/1.4.1/evidence/freebuff/acceptance.json).
- **Acceptance evidence and common benchmark** — `audits/results/1.4.1/provider-status.json` records the exact status of all four providers. DeepAI Code completed the common benchmark in 44.4s, FreeCode in 135.3s, Freebuff in 29.4s, and Capy in 26.7s, each with verified files. Capy used device mode with the free `particle/particle-1` model. Evidence: [audits/results/1.4.1/evidence/common-benchmark.json](audits/results/1.4.1/evidence/common-benchmark.json).
- **Release decision** — all four providers reached ACCEPTED with real evidence, so **1.4.1 is approved as a release candidate for the provider expansion**. The separate 1.4.0 Family Beta audit remains **BLOCKED** on second-device checks; Family Beta is not ready. No acceptance criterion was weakened.
- **Windows packaging** — `MashForge-Setup-1.4.1.exe`, `MashForge-Portable-1.4.1.exe`, and `win-unpacked/MashForge.exe`; 1.4.0 and earlier artifacts remain in `release/`.

## What's new in 1.4.0

- **Network authentication** — profiles created from another device require a password; passwords are hashed with scrypt; login issues opaque bearer session tokens stored hashed with 30-day expiry; failed logins lock the profile temporarily; sessions can be listed and revoked; password changes revoke other sessions; API routes require `Authorization: Bearer <sessionToken>` instead of a client-supplied profile header; WebSocket connections authenticate with the `Sec-WebSocket-Protocol: mashforge, <sessionToken>` header; legacy local profiles can be claimed only from the host computer, and forwarded/tunneled or cross-site requests are rejected. See [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md).
- **Verification that observes real launches** — the launch stage can observe the launched game process/window on Windows; if observation was requested and no process is seen, launch is marked blocked instead of passed; manual in-game passes require recorded evidence. See [docs/VERIFICATION.md](docs/VERIFICATION.md).
- **Witcher 3 adapter fix** — `mods.settings` is resolved from the actual OneDrive Documents location (`Documents\The Witcher 3\mods.settings`) with explicit override support, and entries are written as `Enabled=true`/`Enabled=false` matching the game format.
- **1.4.0 release audit certification** — Audits 1, 2, 3, 8, and 9 were rerun with real evidence. Audits 2, 3, 8, and 9 pass; Audit 1 remains blocked only on real second-device/two-device checks. The 1.4.0 certification is **BLOCKED** (54 passed, 0 failed, 9 blocked, 0 not tested) and **Family Beta is not ready**. See [audits/results/1.4.0/certification.md](audits/results/1.4.0/certification.md).
- **Windows packaging** — `MashForge-Setup-1.4.0.exe`, `MashForge-Portable-1.4.0.exe`, and `win-unpacked/MashForge.exe`; 1.3.0 and earlier artifacts remain in `release/`.

### 1.3.0 highlights

- **Copy to Agent (Agent Bridge)** (`/agent-bridge`, project **Copy to Agent** tab) — create a task, download a portable package zip (instructions, task, context, and project files), hand it to any agent or local model, then import the returned zip/files/report. MashForge previews added/modified/deleted/renamed/conflict files, flags executables and suspicious scripts, lets you accept files selectively, snapshots before applying, and supports rollback. No MashForge plugin, MCP server, account, API key, or special agent command is required. See [docs/AGENT-BRIDGE.md](docs/AGENT-BRIDGE.md).
- **Specialized roles** — Researcher, Designer, Developer, Tester, and Reviewer are provider-independent and available for Copy to Agent tasks, built-in AI runs, and multi-agent orchestration tasks. Each role defines focus, deliverables, instructions, default prompt, and acceptance criteria.
- **Real creation templates** — every adapter declares explicit templates with creation level (`native`, `scaffold`, `source-project`, `import-only`), scaffolded files, build requirements, install method, validation, limitations, and required tools. Examples: Minecraft resource pack and data pack (native), Stardew Content Patcher pack (native) and SMAPI mod (scaffold), Cyberpunk CET Lua (native) and redscript (scaffold), BepInEx config pack (native) and plugin (scaffold), GMod Lua addon (native), BG3 source project (source-project), Bethesda/Witcher scaffolds. See [docs/TEMPLATES.md](docs/TEMPLATES.md).
- **Project lifecycle metadata** — edit name, description, version, changelog, tags, game version, loader, license, source URL, compatibility, build config, and dependencies; lifecycle history records created/updated/template/build/validation/install/uninstall/enable/disable/launch/publish/import/export/rollback/verification/agent/agent-bridge/catalog events; release artifacts record name, path, size, SHA-256, kind, and reproducibility and can be downloaded with hash verification.
- **Verification workflow** (`/projects/:id` **Verify** tab) — runs structure, dependencies, build, integrity, install, preserve, launch, behavior, and uninstall stages; reports `verified`, `partial`, `blocked`, `failed`, or `not-tested` with explicit `buildVerified`, `installationVerified`, `launchVerified`, and `inGameVerified` flags. Manual verification records what a person observed in-game; MashForge never reports a mod as working merely because files installed. See [docs/VERIFICATION.md](docs/VERIFICATION.md).
- **Optional provider improvements** — LM Studio provider kind, model discovery (`/api/ai/models` and per-provider models), `contextLimit`, `timeoutMs`, `maxRetries`, and `workspaceAccess` settings, explicit fallback provider (`fallbackProviderId`, `allowFallback`) that never silently switches to a paid provider, classified provider errors (auth/quota/rate-limit/unavailable/model/context/timeout/network/invalid-response) with suggestions and a Copy to Agent fallback button.
- **Catalog metadata and verification** — publish source URL, license, release notes, verified badge, archive SHA-256 verification, and version metadata.
- **UI integration** — `/agent-bridge` page, Copy to Agent buttons in project/Create/Agents/Settings/Multi-Agent, template selection cards in Create and Game Workspace, Verify tabs and pills in Project/Game Workspace/Mod Manager, metadata modal, lifecycle/snapshot history, and release artifact downloads.
- **Windows packaging** — `MashForge-Setup-1.3.0.exe`, `MashForge-Portable-1.3.0.exe`, and `win-unpacked/MashForge.exe`; 1.2.0 artifacts remain in `release/` as a recovery path.

## What's inside

- **Discover** — featured carousel, browse by game, Our picks, New this week, multiplayer row, search, sort, genre/game filters, and a local catalog that starts with the built-in **MashForge Test Lab** test mashup plus anything you create and publish locally.
- **Mashup pages** — hero video/cover, tagline, creator, rating, required games with library status, recipe steps, first-launch notes, media gallery, safety notes, report flow, favorites, and related mashups.
- **One-click Play** — real game launch for published mod projects (install → validate → launch the actual game with backup/restore), and a clearly labeled built-in **MashForge Arena** preview for catalog mashups that do not have a real mod project.
- **Library** — installed mashups, active downloads, updates, favorites, recent plays, storage stats, and uninstall with restore confirmation.
- **Create** — pick a supported game and a real creation template to scaffold a **real mod project** on disk, edit files in the project workspace, run a tool-using AI coding agent, an approved external coding agent, or **Copy to Agent**, validate, build, install, enable/disable, launch the game, verify, publish, export, and roll back. Templates show their creation level, files, build requirements, install method, validation, limitations, and required tools before you create.
- **Game Library** — one unified library for Steam, Epic, GOG, Riot, Xbox, manual installs, and catalog games. Steam discovery reads `libraryfolders.vdf` and `appmanifest_*.acf` across multiple libraries; Epic discovery reads local `.item` manifests; missing installs are shown as missing instead of being counted as installed. Discovery is read-only and never modifies game files. Manual games and extra Steam/Epic folders are supported.
- **Upload & Import** — local-only upload workflow with drag/drop, file and folder pickers, progress, archive inspection preview, duplicate detection (hash and name), executable/script warnings, safe fallback for unsupported files, and import as a new mod project or add-to-project with a rollback snapshot. Minecraft resource packs, SMAPI mods, MashForge project archives, single textures/configs/localization files, and generic overlays are detected. Uploaded files are never executed automatically.
- **Bring your own coding agent** — Agent Manager for the built-in agent plus Capy (official API), DeepAI Code (CLI), FreeCode (FreeCode Desktop automation), Freebuff (interactive CLI), OpenCode, Claude Code, Codex, Aider, Continue, Cline, Roo Code, and custom CLI agents. MashForge detects installed CLIs, records capabilities and honest provider status, requires explicit approval (file access, optional shell, executable SHA-256 for CLI/desktop agents), blocks runs if the executable changes, snapshots before every run, captures output, and supports accept/reject review with rollback. See [docs/PROVIDERS.md](docs/PROVIDERS.md).
- **Shared instruction contract** — the built-in agent and every external agent receive the same 10-section MashForge Task Contract, rendered into the agent's native instruction style (`AGENTS.md`, `CLAUDE.md`, `.conventions.md`, `.clinerules`, `.roo/rules`, `.continue/rules`, system prompt, or stdin). Audit copies are written to `.mashforge/agents/<runId>/`.
- **Mod platform** — modular game adapters with an honest capability matrix and explicit creation templates: Minecraft Java resource packs and data packs, Stardew Valley SMAPI and Content Patcher packs, Bethesda Data/plugins (Skyrim SE, Fallout 4), The Witcher 3 folder/script mods, Cyberpunk 2077 root/CET Lua/redscript, Baldur's Gate 3 source projects and `.pak` mods, BepInEx/Thunderstore plugins and config packs, Garry's Mod Lua addons, GTA V scripts/ASI, Terraria `.tmod`, a generic overlay, and an explicit unsupported adapter for content-restricted games. Every adapter installs real files with backup/restore, enable/disable, and uninstall; creation levels are reported honestly (`native`, `scaffold`, `source-project`, `import-only`).
- **Mod Manager** (`/mods`) — one place for installed mods across games: project status, dependency checks and graph, duplicate/conflict detection, load order, conflict resolution (keep winner or disable loser), enable/disable, and uninstall.
- **Mod Catalog** (`/mod-catalog`) — self-hosted catalog for publishing project archives with version, source URL, license, release notes, and compatibility metadata; searching/filtering by game/loader/tags; SHA-256-verified downloads and archive hash verification; verified badge; favorites; download history; install into another profile; unpublish; and delete. Download counts increment only on real downloads; executables are warned about and never executed.
- **Multi-Agent orchestration** (`/multi-agent`) — split work across isolated copies of a project, assign external agents or **Copy to Agent** per task, choose a specialized role, review task diffs, merge accepted files with conflict detection, roll back a merge, retry, or cancel. The primary project is snapshotted before merge.
- **Copy to Agent** (`/agent-bridge`) — agent-independent task packages and result import with preview, selective acceptance, conflict/executable/suspicious-file flags, snapshots, and rollback. Works with ordinary portable instructions; no MashForge plugin, MCP server, account, API key, or agent installation is required.
- **Verification** — stage-by-stage verification (structure, dependencies, build, integrity, install, preserve, launch, behavior, uninstall), optional Windows process/window observation for real launches, evidence-gated manual in-game records, honest `verified`/`partial`/`blocked`/`failed`/`not-tested` status, and explicit build/installation/launch/in-game flags.
- **Network authentication** — scrypt password hashing, opaque bearer session tokens stored hashed, 30-day sessions, login lockout, session listing/revocation, password changes, loopback-only legacy profile claim, and WebSocket token authentication.
- **Game Workspace** (`/games/:slug`) — per-game compatibility, support level, install path, projects, mod status, load order, and quick actions for creating, uploading, opening Mod Manager, or browsing the catalog.
- **Collaboration** — project collaboration sessions with owner/editor/reviewer/viewer roles, member invites by handle, file proposals that require approval before apply, snapshots before every apply, sync, and role enforcement. Lobby membership does not grant project access.
- **Unified library and UI** — favorites, support-level filters, workspace views, network diagnostics in Settings, and 1.2 navigation for Mod Manager, Mod Catalog, Multi-Agent, and Game Workspace.
- **AI agent** — configurable providers (OpenAI, Anthropic, Ollama, LM Studio, OpenRouter, any OpenAI-compatible endpoint), API key storage, model discovery, context/timeout/retry/workspace-access settings, explicit fallback provider, classified provider errors with suggestions, project inspection, multi-file read/write/delete, shell build/test commands, validation/build tools, progress reporting over WebSocket, cancellation, run history, and rollback snapshots. Local providers (Ollama/LM Studio) are first-class; MashForge never silently switches to a paid provider and never requires a Codex or Claude subscription.
- **MashForge Net** — public lobby browser, lobby creation (private invite link or public, up to 256 players depending on the mashup), invite links (`/j/<code>` and `mashforge://j/<code>`), live player list, ready states, host controls (start, lock, kick, visibility, host handoff), lobby chat, and friends invites.
- **Voice chat** — real peer-to-peer WebRTC audio with mute, deafen, speaking indicators, and a microphone test in Settings.
- **MashForge Arena** — a real-time, server-authoritative, playable multiplayer session themed around each mashup (1600×900 arena, 20 Hz server loop, orbs, dash, leaderboard, countdown, results, chat bubbles, ping). It is the built-in preview that makes Play work end-to-end without touching real game folders.
- **Friends** — friends list with presence, requests, add by handle, friend code, or display name, direct messages with bot replies, and lobby invites.
- **Settings** — profile, multiple local profiles for testing multiplayer, game library scanning (Steam/Epic/GOG/Riot/Xbox + demo library), per-game install/executable/mods paths, downloads/storage, voice devices and mic test, MashForge Net defaults and connection diagnostics, **AI & modding** provider configuration (including LM Studio, model discovery, context/timeout/retry/workspace access, fallback provider, default role, provider test error details and Copy to Agent fallback), appearance, and an honest About page.
- **Desktop shell** — Electron frameless window, custom titlebar controls, `mashforge://` protocol handling, single-instance lock, microphone permission handling, and a bundled local backend.

## Quick start

Requirements: Node.js 22+ (tested on Node 26), npm, Windows for the desktop shell (the web app works anywhere).

```bash
npm install
npm run dev
```

- Web app: http://127.0.0.1:5180
- Local backend: http://127.0.0.1:8787

### Desktop app (Electron)

```bash
npm run electron:dev      # Vite + backend + Electron with hot reload
npm run electron:start    # build renderer + server bundle, then launch Electron
```

### Production web build

```bash
npm run build
npm start                 # serves the built app + API + WebSocket on http://127.0.0.1:8787
```

### Real mod projects & AI agent

1. Open **Create**, pick a supported game and a creation template, and choose **Create real project**. MashForge scaffolds real files under `<dataDir>/projects/<profileId>/<projectId>/` and records the template, creation level, and lifecycle history.
2. The project workspace lets you edit files, edit lifecycle metadata (version, changelog, tags, game version, loader, license, source URL, compatibility, dependencies), validate the manifest and adapter, build, install into the game folder with backups, enable/disable, launch the actual game, run verification, publish to Discover, export a `.mashforge.zip`, download release artifacts with SHA-256, and roll back history.
3. To use the AI agent, open **Settings → AI & modding**, add a provider (for example Ollama at `http://127.0.0.1:11434/v1`, LM Studio at `http://127.0.0.1:1234/v1`, OpenAI at `https://api.openai.com/v1`, Anthropic at `https://api.anthropic.com`, or any OpenAI-compatible server), discover models, and test it. Then open a project → **AI agent**, choose a role, describe the change, and start a run. Every run snapshots the project first so you can roll back. Provider errors report auth/quota/rate-limit/unavailable/model/context/timeout/network details with suggestions and an explicit configured fallback or Copy to Agent option.
4. To use any agent without configuring a provider, open a project → **Copy to Agent** (or `/agent-bridge`), create a task, download the package zip, give it to your agent or local model, then import the returned files and accept them selectively. See [docs/AGENT-BRIDGE.md](docs/AGENT-BRIDGE.md).
5. To install an existing mod, use **Create → Mod projects → Import mod archive** and point at a local `.zip`. If the archive contains `mashforge.mod.json`, its adapter and install root are used; otherwise it is installed through the generic overlay adapter into the folder you choose.

Supported adapters in 1.4.1 (support levels and creation templates are shown in the UI and API):

| Adapter | Games | Support | Templates (creation level) | What it does |
| --- | --- | --- | --- | --- |
| `minecraft-resourcepack` | Minecraft: Java Edition | full | `minecraft-resource-pack` (native), `minecraft-data-pack` (native) | Real resource pack (`pack.mcmeta`, `en_us.json`, generated PNG textures/icon) or data pack (`pack.mcmeta`, function tags, `.mcfunction`), deterministic zip build, install to `.minecraft/resourcepacks` or world `datapacks`, backup/restore, launcher detection |
| `stardew-smapi` | Stardew Valley | partial | `stardew-smapi-mod` (scaffold), `stardew-content-patcher` (native) | Real SMAPI C# project (`manifest.json`, `.csproj`, `ModEntry.cs`) with `dotnet build` against SMAPI assemblies, or a Content Patcher content pack (`manifest.json`, `content.json`) that builds without `dotnet`; install to `Mods/`, launch through SMAPI |
| `bethesda-data` | Skyrim SE, Fallout 4 | partial | `bethesda-loose-files` (scaffold), `bethesda-plugin-data` (scaffold) | Loose files into `Data/`, `.esp`/`.esm`/`.esl` plugin tracking, `plugins.txt` load order, per-file backup/restore, enable/disable, conflict resolution. Does not author binary plugins. |
| `witcher3-mods` | The Witcher 3 | partial | `witcher3-folder-mod` (scaffold), `witcher3-script-mod` (scaffold) | Folder mods under `Mods/mod<slug>`, `mods.settings` enable/disable and priority load order, backup/restore. Does not author REDkit assets or compile WitcherScript. |
| `cyberpunk2077` | Cyberpunk 2077 | partial | `cyberpunk-root-mod` (scaffold), `cyberpunk-cet-lua` (native), `cyberpunk-redscript` (scaffold) | Root-relative `archive/`, `r6/`, `bin/` files, CET Lua mod scaffold, redscript scaffold, loader detection, conflict detection, backup/restore. Load order is rejected. |
| `bg3-pak` | Baldur's Gate 3 | partial | `bg3-source-mod` (source-project) | `.pak` files into `Mods/`, `modsettings.lsx` module updates that preserve unrelated modules, backup/restore. Creates an honest source project (`info.json`, `meta.lsx`, `Public/`) and source zip; does not write LSPK `.pak` files, so install requires a `.pak`. |
| `bepinex-plugins` | Valheim and BepInEx games | partial | `bepinex-plugin` (scaffold), `bepinex-config-pack` (native) | BepInEx plugin folder installs and config packs, enable/disable, backup/restore, conflict detection. Does not compile C# plugins. |
| `gmod-addon` | Garry's Mod | partial | `gmod-lua-addon` (native) | Lua addon folders under `garrysmod/addons`, enable/disable, backup/restore. |
| `gta5-scripts` | GTA V | import-export | — | `scripts/` and ASI/script files, enable/disable, backup/restore. |
| `terraria-tmodloader` | Terraria | import-export | — | `.tmod` files into `Mods/`, enable/disable, backup/restore. |
| `generic-overlay` | Any game with a real install path | import-export | — (import-only) | Installs imported mod archives into a chosen folder with per-file backup/restore. |
| `unsupported-content-restricted` | Counter-Strike 2 and other content-restricted titles | unsupported | — | Explains why MashForge will not install or patch the game instead of pretending to work. |

Support levels are deliberately conservative: `full` means the create/edit/validate/build/install/launch workflow is implemented and tested; `partial` means real install/uninstall/load-order management is implemented and creation may be scaffold-only or game launch is unverified; `import-export` means existing mod files can be installed and managed but MashForge does not author the game's native format. Creation levels are separate: `native` means MashForge creates a real loadable format it can validate/build/install; `scaffold` means real source/config files are created but the game's compiler/loader or external toolchain is required; `source-project` means a source project is packaged without the game's binary container; `import-only` means no authoring. See [docs/TEMPLATES.md](docs/TEMPLATES.md), [docs/VERIFICATION.md](docs/VERIFICATION.md), [docs/FEATURE-AUDIT.md](docs/FEATURE-AUDIT.md) for the full audit, and [docs/RELEASE-CANDIDATE.md](docs/RELEASE-CANDIDATE.md) for installation, troubleshooting, and release notes.

### Game Library (Steam, Epic, and manual games)

Open **Game Library** in the sidebar. MashForge scans local launcher metadata read-only:

- **Steam** — registry/default install paths, `libraryfolders.vdf`, and every `appmanifest_*.acf` in each library. Multiple libraries, secondary drives, and missing install folders are reported separately. Add extra library folders from the Steam panel.
- **Epic Games Launcher** — local `.item` manifests under `%PROGRAMDATA%\Epic\EpicGamesLauncher\Data\Manifests` and existing drives. Add extra manifest folders from the Epic panel.
- **Manual games** — add any game with a name and optional install folder, then configure install/executable/mods paths from the game card.

Missing installs stay visible with a `Missing` status and are not counted as installed. MashForge never writes to Steam/Epic manifests or game folders during discovery.

### Upload & Import

Open **Upload** in the sidebar, or **Upload files** from a project workspace. Drop files/folders or use the pickers. MashForge inspects everything locally before committing:

- ZIP archives are previewed with their file tree; Minecraft resource packs (`pack.mcmeta`), SMAPI mods (`manifest.json`), MashForge project archives, and generic archives are detected.
- Single textures, configs, and localization files are classified and placed in the right project folder.
- Duplicate projects are flagged by SHA-256 or name; executables/scripts are stored but never run automatically; unsupported files get a clear explanation and safe fallback.
- Commit as a new mod project or add files to an existing project after a snapshot, so the change can be rolled back from History.

The upload workflow is local-only: it does not upload game files to an online service.

### Bring your own coding agent

Open **Agents** in the sidebar (or **Settings → AI & modding → Open Agent Manager**):

1. MashForge detects installed providers in priority order: **Capy** (official REST API), **DeepAI Code** (CLI), **FreeCode** (FreeCode Desktop automation), **Freebuff** (interactive CLI), then OpenCode, Claude Code, Codex, Aider, Continue, Cline, Roo Code, and custom CLI agents. Each card shows its integration type, provider status, capabilities, and limitations.
2. Before an external provider can run, approve it explicitly: grant project file access, optionally allow shell commands, and for CLI/desktop agents record the executable's SHA-256. If the executable changes later, runs are blocked until you re-approve. Capy uses `CAPY_API_KEY` in the agent environment; the key is masked and never written to task packages or logs. DeepAI Code uses the signed-in DeepAI Code desktop/CLI account. FreeCode uses the signed-in FreeCode Desktop account through an isolated temporary FreeCode home. Freebuff uses the signed-in Freebuff CLI account.
3. Assign a default agent or a per-project agent. Start a run from the project workspace; MashForge snapshots the project, materializes the shared MashForge Task Contract in the agent's instruction file, captures output, and diffs the result. Capy cloud runs upload a Copy to Agent package and import the returned archive; Capy device runs use `CAPY_DEVICE_ID` and `CAPY_PROJECT_ID` with a linked workspace.
4. Review the run: **Accept** keeps the changes; **Reject** rolls the project back to the pre-run snapshot. Use **Status** on a provider card to record honest acceptance evidence; `ACCEPTED` requires approval, a successful connection test, and non-mock evidence.
5. Copy to Agent remains available for every provider as a fallback: create and export a package from the provider card, run it in the provider's own app, then import the returned files for review and rollback.

The built-in agent uses the same contract and remains available without any external CLI. External agents are responsible for their own model access and authentication (for example, Codex CLI can use a local Ollama provider with `--oss --local-provider ollama`). See [docs/PROVIDERS.md](docs/PROVIDERS.md) for the exact capability and status matrix.

### Mod Manager and game adapters

Open **Mod Manager** in the sidebar (`/mods`). It lists every mod project across games with its status, installed files, dependencies, conflicts, and load order:

- **Status** — ready, installed, disabled, conflict-detected, missing-dependency, version-incompatible, and unsupported states are computed from the project manifest, installed files, and game adapter.
- **Dependencies** — declare dependencies in `mashforge.mod.json`; Mod Manager checks presence and version ranges and draws a dependency graph.
- **Conflicts** — adapters report target paths claimed by multiple installed mods. Resolve by keeping the winner (disabling the loser) or disabling the loser; the winner is always restored.
- **Load order** — games with load-order support (Bethesda `plugins.txt`, Witcher `mods.settings`) can be reordered; adapters without load order explain why and reject reordering.
- **Enable/disable/uninstall** — adapters move or isolate disabled files and restore backups on uninstall. Empty folders created by a mod are pruned on uninstall.

Game adapters are intentionally honest about their limits. Bethesda and Witcher adapters manage real loose files/folders and load order but do not author binary ESP/ESM/ESL plugins or WitcherScript/REDkit assets. Cyberpunk, BG3, GTA V, and Terraria adapters install existing mod files but do not generate native archives. Counter-Strike 2 is marked unsupported.

### Mod Catalog

Open **Mod Catalog** (`/mod-catalog`) to publish a project archive to this MashForge server:

1. Choose a project, listing name, version, description, tags, categories, visibility (public, unlisted, or private), source URL, license, and release notes.
2. MashForge builds the project if needed, creates a deterministic archive, records its SHA-256 and version metadata, and lists it for profiles on the same server. Download counts start at zero and increment only on real downloads.
3. Other profiles can search/filter, favorite, download the zip (the server verifies the archive hash before sending and returns `x-mashforge-sha256`), verify the archive hash, view download history, or install the listing as a new project. Verified listings show a verified badge.
4. Owners can publish new versions, unpublish, or delete a listing. Executables/scripts in archives are flagged and never executed automatically.

The catalog is self-hosted/local by design: there is no invented rating or download data, and nothing is uploaded to a third-party service.

### Multi-Agent orchestration

Open **Multi-Agent** (`/multi-agent`) to split a change across external agents:

1. Pick a project, describe the change, and either let MashForge auto-split it into inspect/plan, implement, and validate/build tasks or define custom tasks with per-task agents and roles (Researcher, Designer, Developer, Tester, Reviewer).
2. Each task runs in an isolated copy of the project, so agents cannot overwrite each other's work. The primary project is not modified until merge. Tasks can use an approved external agent or **Copy to Agent** mode (no agent installation required).
3. Review each task's changed/added/deleted files and accept or reject it. Merge accepted files with `fail-on-conflict` or `last-wins`; the primary project is snapshotted before merge so **Roll back merge** restores it.
4. Retry failed tasks or cancel a running orchestration. Orchestration uses external agents or Copy to Agent; the built-in agent remains available for single-agent project runs.

### Collaboration and Game Workspace

- **Collaboration** — open a project → **Collaborate** to start a session, invite profiles by handle, and assign editor, reviewer, or viewer roles. Editors and the owner submit file proposals; proposals never change the project until a reviewer/owner approves and an editor/owner applies them. Applying creates a project snapshot first. Collaborators can read the project and sync; lobby membership does not grant project access.
- **Game Workspace** — open `/games/<slug>` from Game Library to see compatibility, support level, creation templates and notes, install path, projects, mod status, verification pills, and load order for one game, with quick actions to create a project, upload/import, verify, copy to agent, open Mod Manager, or browse the catalog.
- **Copy to Agent** — open `/agent-bridge` or a project's **Copy to Agent** tab to create a task, choose a role and package mode (`complete`, `instructions-only`, or `selected`), download the package zip, and import returned files/reports with preview, selective acceptance, conflict/executable/suspicious flags, snapshots, and rollback. See [docs/AGENT-BRIDGE.md](docs/AGENT-BRIDGE.md).
- **Verification** — open a project's **Verify** tab to run structure, dependencies, build, integrity, install, preserve, launch, behavior, and uninstall stages, record manual in-game observations, and view report history. Reports distinguish build verified, installation verified, launch verified, and in-game behavior verified; see [docs/VERIFICATION.md](docs/VERIFICATION.md).

### Play with someone on another PC (LAN)

```bash
npm run start:lan         # builds, then serves the app on 0.0.0.0:8787
```

1. The host runs `npm run start:lan` and opens Settings → MashForge Net → Connection to see the share address (for example `http://192.168.1.24:8787`).
2. The other player opens that address in a browser, or launches the desktop app pointed at it:
   ```powershell
   $env:MASHFORGE_SERVER_URL="http://192.168.1.24:8787"; npm run electron:start
   ```
3. Both create a profile, then create/publish mashups, add each other by handle, create a lobby, and share the invite link. The invite link automatically uses the LAN address, so it opens straight into the lobby on the other PC. Chat, voice, and the arena all run through the same shared backend.

For a desktop-hosted LAN session, run `npm run electron:lan` (binds the bundled backend to `0.0.0.0` and uses the LAN address in invite links).

Network hosting requires authentication. Profiles created from another device need a password; API calls use `Authorization: Bearer <sessionToken>`; WebSocket connections use `Sec-WebSocket-Protocol: mashforge, <sessionToken>`. A profile created locally before 1.4.0 can be claimed from the host computer only (`POST /api/auth/local-claim`); forwarded/tunneled and cross-site requests are rejected. See [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md).

### Play across the internet (different networks, e.g. TN ↔ NM)

```bash
npm run start:online      # builds, opens a public HTTPS tunnel, and starts MashForge
```

1. The host runs `npm run start:online`. On first run it downloads `cloudflared` once to `~/.mashforge/bin/`, opens a Cloudflare quick tunnel, and prints a public URL such as `https://conference-thoughts-camera-found.trycloudflare.com`.
2. Send that public URL to the other player. They open it in a browser, or launch the desktop app pointed at it:
   ```powershell
   $env:MASHFORGE_SERVER_URL="https://conference-thoughts-camera-found.trycloudflare.com"; npm run electron:start
   ```
3. Both create a profile. The host can keep using `http://127.0.0.1:8787` locally; invite links automatically use the public HTTPS URL, so the other player joins straight into the lobby from anywhere.
4. Create and publish mashups, add each other by handle, DM, create a lobby, chat, join voice, and start the arena — all through the same shared backend. The public URL is HTTPS, so browsers allow microphone access and WebSockets use `wss://`.

Keep the `start:online` window open while playing. The quick-tunnel URL changes each run. For a stable address, use a named Cloudflare tunnel or any reverse proxy:

```powershell
# Named tunnel by name (cloudflared config already routes your hostname to the local port)
$env:MASHFORGE_TUNNEL_NAME="mashforge"; $env:MASHFORGE_PUBLIC_URL="https://mashforge.example.com"; npm run start:online

# Or a token-based tunnel (dashboard-managed)
$env:MASHFORGE_TUNNEL_TOKEN="<token>"; $env:MASHFORGE_PUBLIC_URL="https://mashforge.example.com"; npm run start:online
```

You can also set `MASHFORGE_CLOUDFLARED_ARGS` to pass extra arguments to `cloudflared tunnel run`. Named-tunnel mode requires `MASHFORGE_PUBLIC_URL` so invite links use your custom domain; no domain is hardcoded. Voice uses WebRTC with public STUN servers; if both players are behind strict/symmetric NATs, set `MASHFORGE_TURN_URL`, `MASHFORGE_TURN_USERNAME`, and `MASHFORGE_TURN_CREDENTIAL` to a TURN server you control.

### Packaging a Windows installer

```bash
npm run electron:build
```

Outputs go to `release/`:

- `MashForge-Setup-1.4.5.exe` — NSIS installer (per-user, choose install directory, desktop + Start Menu shortcuts, `mashforge://` protocol registration at install; uninstall removes the protocol registration).
- `MashForge-Portable-1.4.5.exe` — portable single-file build (does not register `mashforge://` because it runs from a temporary extraction directory; install the NSIS build to register the protocol).
- `release/1.4.5/win-unpacked/` — unpacked app used for smoke tests.

The 1.4.4 and earlier installers, portable builds, and unpacked app remain in `release/` as a recovery path; the frozen `v1.4.4-rc`, `v1.4.3-rc`, `v1.4.2-rc`, and `v1.4.1-rc` release assets were not rebuilt.

The packaged app is named **MashForge** and uses its own `%APPDATA%\MashForge\data` directory, so it can sit alongside other apps without sharing data or its single-instance lock. The packaged app includes `data/seed/**` (one built-in test mashup + 56 games), `dist/**`, `dist-server/**`, and production dependencies including `adm-zip`. Uninstalling removes the app files and shortcuts but preserves `%APPDATA%\MashForge\data` so profiles, projects, installs, and settings survive upgrades and reinstalls.

## Testing

```bash
npm run typecheck         # TypeScript across frontend, shared, server
npm run test:server       # API + WebSocket + arena + mod platform + AI agent + launchers + uploads + BYOA + 1.2 adapters/mod manager/orchestration/catalog/collaboration + 1.3 Copy to Agent/verification/templates/metadata/providers + 1.4 authentication/authorization/verification observation + restart recovery + 1.4.1 provider registry/Capy API/DeepAI CLI/FreeCode/Freebuff tests
npm run test:arena        # Arena math unit tests
npm run test:audits       # Release audit framework: checklists, gates, validation, certification rules
npm run test:e2e          # Playwright E2E against a fresh server on port 8799 (includes Game Library, Upload, Agents, Mod Manager, Mod Catalog, Multi-Agent, Game Workspace, Collaboration, Copy to Agent, Verification, Templates, Settings 1.3, and 1.4 auth flows)
npm run audit:list        # List Audits 1–9 and the release gate table
npm run audit:baseline -- --release 1.4.0  # Generate a draft audit baseline + certification
npm run electron:build    # Windows NSIS installer + portable exe
```

Current release-candidate results are recorded in [docs/RELEASE-CANDIDATE.md](docs/RELEASE-CANDIDATE.md).

## Release audits (1.4.0 onward)

MashForge releases from 1.4.0 onward are gated by mandatory audits 1–9. The repeatable procedures, machine-readable checklists, JSON schemas, evidence rules, and release-gate table live in [audits/README.md](audits/README.md). The 1.4.0 certification is **BLOCKED** only by Audit 1 checks that require a separate physical Windows PC and two-device collaboration evidence; Audits 2, 3, 8, and 9 pass with real evidence. Coverage is 5 audits / 63 checks: 54 passed, 0 failed, 9 blocked, 0 not tested. **Family Beta is not ready** (`familyBetaReady: false`). See [audits/results/1.4.0/certification.md](audits/results/1.4.0/certification.md). The 1.4.1 provider expansion does not change the audit requirements; all four providers are ACCEPTED in [audits/results/1.4.1/provider-status.json](audits/results/1.4.1/provider-status.json), while Family Beta remains blocked on second-device checks.

## Architecture

```
electron/          Electron main + preload + builder config
server/            Express + ws backend, JSON store, game scan, lobbies, arena, create, installs
  adapters/        Game adapters: minecraft-resourcepack, stardew-smapi, bethesda-data, witcher3-mods, cyberpunk2077, bg3-pak, bepinex-plugins, gmod-addon, gta5-scripts, terraria-tmodloader, generic-overlay, unsupported-content-restricted
  launchers/       Read-only Steam/Epic discovery (libraryfolders.vdf, appmanifest_*.acf, .item manifests)
  agents/          Shared MashForge Task Contract, priority provider registry/detection (Capy, DeepAI Code, FreeCode, Freebuff, existing CLIs), external agent manager (CLI + Capy API + FreeCode Desktop + Freebuff interactive CLI + Copy to Agent), multi-agent orchestrator, specialized roles (roles.ts)
  agentBridge.ts   Copy to Agent packages, import preview, selective accept, rollback
  verification.ts  Stage-by-stage verification reports and manual verification
  uploads.ts       Local upload inspection, archive preview, duplicate detection, staging, commit
  mods.ts          Real project files, templates, validation, build, install/backup/restore, publish, export, metadata, artifacts, history
  modManager.ts    Dependency/conflict/duplicate detection, load order, conflict resolution
  modCatalog.ts    Self-hosted catalog publish/search/download/hash verify/favorite/install/unpublish
  collab.ts        Collaboration sessions, roles, proposals, review/apply, snapshots, sync
  ai.ts            Provider adapters (OpenAI-compatible, Anthropic, Ollama, LM Studio), model discovery, error classification, fallback, tool-using coding agent
  rateLimit.ts     API rate limiting
shared/types.ts    Shared TypeScript contract (REST + WebSocket + domain types)
src/               React 19 + Vite renderer
  components/      Shell, titlebar, sidebar, cards, carousel, modals, search palette, play flow, CollabPanel, CopyToAgentPanel, VerificationPanel
  pages/           Onboarding, Discover, MashupDetail, Library, GameLibrary, Upload, Agents, Create, Project, ModManager, ModCatalog, MultiAgent, GameWorkspace, AgentBridge, MashForgeNet, Lobby, Play, Friends, Settings, Invite
  state/           AppContext (profile, library, friends, lobbies, WS), PlayFlowContext, VoiceContext
  game/            MashForge Arena canvas renderer + HUD + math
  styles/          Launch-era design tokens and page styles
public/media/      Local covers, previews, gallery images, game art, brand icons
data/seed/         Launch-era catalog + games seed
data/runtime/      Runtime JSON database, projects, installs, backups (created on first run)
docs/              Contract, feature audit, release candidate notes
tests/e2e/         Playwright end-to-end suite + screenshots
```

### How Play works

**Real mod project (published from a project workspace):**

1. `POST /api/projects/:id/publish` builds the project if needed and publishes a mashup with `modProjectId` and `recipe.mode = "real-mod"`.
2. `POST /api/library/:slug/launch` resolves the project and game adapter, installs the mod into the game folder with a backup if it is not already installed, and launches the actual game (Minecraft Launcher, SMAPI, direct executable, or Steam).
3. The PlayFlow overlay shows a real **Game launched** result. If the adapter or game path is missing, it returns a clear blocked reason instead of silently falling back to the Arena.
4. Lobby hosts can start a real game session; clients receive `lobby:started` with `mode: "game"` and launch their copy of the game.

**Catalog mashup / Arena preview:**

1. `POST /api/library/:slug/install` starts an async recipe run and emits `install:progress` over WebSocket.
2. The server stages a folder under `<dataDir>/installs/<profileId>/<slug>/` with `recipe.json`, `manifest.json`, and `README.txt`, then emits `install:done`.
3. `POST /api/library/:slug/launch` creates (or joins) a server-authoritative MashForge Arena session and returns `{ mode: "arena", arenaId, preview: true }`.
4. The renderer opens `/play/:slug?arena=...`, sends inputs over WebSocket (`arena:input`), and receives `arena:state` at 20 Hz. The UI labels this as a built-in preview, not real game execution.

### How MashForge Net works

- Lobbies live in memory and are snapshotted to the JSON store. Codes look like `turbo-toucan-ynb6`.
- Invite links are `/j/<code>` in the web app and `mashforge://j/<code>` in Electron. The join input accepts a full link or just the code. Invite links use the public URL when `MASHFORGE_PUBLIC_URL` is set, the LAN address when the backend is bound to `0.0.0.0`, and the current origin otherwise.
- Voice uses WebRTC peer-to-peer audio; the backend only relays SDP/ICE signaling (`voice:join`, `voice:signal`, `voice:peers`, `voice:speaking`).
- The host starts the session for everyone; clients receive `lobby:started` and navigate to the arena together.

## What's real vs. preview

**Real and working:** catalog/search, profiles, network authentication with scrypt passwords and bearer sessions, library installs with staged files, uninstall, real mod project files and creation templates, file editing, validation, build, install/backup/restore, enable/disable, game launch adapters, imported mod archives, read-only Steam/Epic discovery with manual libraries, local upload inspection/import with duplicate detection and safe fallback, configurable AI providers (including local Ollama/LM Studio) with model discovery, error classification, explicit fallback, and a tool-using coding agent, approved external coding agents with the shared MashForge Task Contract, Copy to Agent packages/import/selective accept/rollback, specialized roles, project lifecycle metadata and release artifacts, stage-by-stage verification with real launch observation and evidence-gated manual in-game records, run history and rollback, publishing, MashForge Net lobbies, invite links, chat, host controls, WebRTC voice signaling and audio, the MashForge Arena multiplayer game, friends/DMs, settings, game scanning, Mod Manager with dependency/conflict/load-order management, the self-hosted Mod Catalog with metadata and hash verification, multi-agent orchestration with isolated task copies, roles, Copy to Agent mode, and merge/rollback, project collaboration with roles and reviewed proposals, Game Workspace, Electron shell, `mashforge://` deep links, and the Windows installer/portable builds.

**Real game adapters:** Minecraft Java resource packs and data packs, Stardew Valley Content Patcher packs, Cyberpunk CET Lua, BepInEx config packs, and Garry's Mod Lua addons create real files and install into the game folder with backups. Stardew SMAPI mods, Bethesda (Skyrim SE/Fallout 4), Witcher 3, Cyberpunk root/redscript, BepInEx plugins, and BG3 source projects create real source/config scaffolds; BG3 source projects require a `.pak` for install. GTA V, Terraria, and generic overlay adapters install and manage existing mod files with backups, enable/disable, and uninstall. Support levels are shown honestly: `full`, `partial`, `import-export`, or `unsupported`. MashForge does not author binary ESP/ESM/ESL plugins, WitcherScript/REDkit assets, LSPK `.pak` files, or native Cyberpunk/GTA/Terraria archives, and does not patch content-restricted games such as Counter-Strike 2. In-game behavior is never claimed without manual verification; The Witcher 3 in-game verification was recorded with a real WitcherScript mod and in-game notification screenshots.

**Recipe-driven preview:** catalog mashups without a real mod project still stage a recipe and launch the built-in **MashForge Arena** preview themed around the mashup. The UI labels it as a preview; it does not patch or launch third-party games.

## Notes

- Profiles are local-only (no email/password). Use Settings → Profile → "Add another profile" or a second browser context to test multiplayer on one PC, or use the LAN steps above for two PCs.
- Environment variables: `MASHFORGE_HOST` (default `127.0.0.1`; set `0.0.0.0` for LAN), `MASHFORGE_PORT` / `PORT` (default `8787`), `MASHFORGE_DATA_DIR`, `MASHFORGE_PUBLIC_URL`, `MASHFORGE_SERVER_URL` (Electron remote-server mode), `MASHFORGE_TUNNEL_NAME` / `MASHFORGE_TUNNEL_TOKEN` / `MASHFORGE_CLOUDFLARED_ARGS` for persistent tunnels, and optional `MASHFORGE_TURN_URL` / `MASHFORGE_TURN_USERNAME` / `MASHFORGE_TURN_CREDENTIAL` for strict-NAT voice.
- The demo library marks 8 popular games as installed so Create works out of the box; turn it off in Settings → Library & games to use only real detected games.
- Data lives in `data/runtime/` in dev, or `%APPDATA%\MashForge\data` in the Electron app. Unpackaged Electron dev runs skip `mashforge://` protocol registration unless `MASHFORGE_REGISTER_PROTOCOL=1` is set, so they do not hijack another app's protocol handler.
- Copy to Agent packages are stored under `<dataDir>/agent-bridge/`; verification reports are stored in `mashforge-db.json` and attached to projects. Imported files are never executed automatically; executables and suspicious scripts are flagged and excluded from default selection.
- Local AI is first-class: Ollama and LM Studio providers work without any hosted subscription. MashForge never silently switches to a paid provider; fallback only happens when you configure a fallback provider and enable `allowFallback`.
