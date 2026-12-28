# MashForge — Backend

Node/Express 5 + `ws` backend for MashForge. TypeScript, ESM, no runtime dependencies beyond `express`, `cors`, `ws`, and Node built-ins.

## Run

```bash
# from the repo root
npm run server            # tsx server/index.ts (default http://127.0.0.1:8787)
npm run dev:server        # tsx watch server/index.ts
npm run build:server      # esbuild bundle -> dist-server/server.mjs
npm start                 # node dist-server/server.mjs
```

Environment / options:

| Option | Env | Default |
| --- | --- | --- |
| `port` | `MASHFORGE_PORT` or `PORT` | `8787` |
| `host` | `MASHFORGE_HOST` | `127.0.0.1` (set `0.0.0.0` for LAN) |
| `dataDir` | `MASHFORGE_DATA_DIR` | `<repo>/data/runtime` |
| `seedDir` | `MASHFORGE_SEED_DIR` | `<repo>/data/seed` (one built-in test mashup + 56 games) |
| Demo bots | `MASHFORGE_DEMO_BOTS=1` | off; seeds the six demo profiles, three bot lobbies, and demo social graph for tests/demos only |
| `staticDir` | — | auto `dist/` when run directly and it exists; explicit option overrides |
| `publicUrl` | `MASHFORGE_PUBLIC_URL` | none (used by `GET /api/network` for invite links) |
| TURN relay | `MASHFORGE_TURN_URL`, `MASHFORGE_TURN_USERNAME`, `MASHFORGE_TURN_CREDENTIAL` | none (optional; added to `iceServers` in `GET /api/network`) |

`startServer(options)` is exported from `server/index.ts` and returns `{ port, host, url, close }`. The module auto-starts only when executed directly (`tsx server/index.ts` or `node dist-server/server.mjs`). `GET /api/network` reports `{ host, port, lanEnabled, lanIps, publicUrl }` so clients can build reachable invite links.

## Tests

```bash
npm run test:server
# or
npx tsx --test server/__tests__/api.test.ts server/__tests__/mods.test.ts server/__tests__/v11.test.ts server/__tests__/v12.test.ts server/__tests__/v13.test.ts
```

The suite starts a server on an ephemeral port with a temp `dataDir`, uses the test-only fixture seed in `server/__tests__/fixtures/seed` with `MASHFORGE_DEMO_BOTS=1` (override with `MASHFORGE_TEST_SEED_DIR`), and removes all temp data on exit. Production uses `data/seed` with one built-in test mashup and no demo bots.

## Data & persistence

- `<dataDir>/mashforge-db.json` — profiles, settings, installs, favorites, recent, friends, requests, DMs, notifications, local mashups, lobby snapshot, library scan state, extra Steam/Epic folders, launcher state, external agents, per-project agent assignments, default agent, 1.2 catalog listings, collaboration sessions, orchestrations, library favorites/workspace state, 1.3 Agent Bridge tasks/imports, verification reports, project metadata/history/release artifacts, provider/settings additions, and the loaded seed catalog/games. Writes are debounced and atomic (temp file + rename).
- `<dataDir>/installs/<profileId>/<slug>/` — staging folder created by the catalog recipe install flow: `recipe.json`, `manifest.json`, `README.txt`, and `files/…` overrides. Removed on uninstall.
- `<dataDir>/projects/<profileId>/<projectId>/` — real mod project files, `mashforge.mod.json`, `package/`, `dist/`, `.mashforge/history/<revision>/` snapshots, and `.mashforge/agents/<runId>/` contract/prompt audit files.
- `<dataDir>/uploads/<profileId>/<uploadId>/` — local upload staging; removed on commit/discard or cleanup.
- `<dataDir>/mod-backups/<profileId>/<installId>/` — backups of files/folders replaced by a real mod install; restored on uninstall.
- `<dataDir>/mod-staging/` — temporary staging used by adapters that build artifacts before install.
- `<dataDir>/mod-catalog/` — published catalog archives and metadata (SHA-256 verified on download).
- `<dataDir>/orchestrations/` — isolated multi-agent task work copies and merge snapshots.
- `<dataDir>/collab/` — collaboration snapshots and sync state (session metadata lives in `mashforge-db.json`).
- `<dataDir>/agent-bridge/` — Copy to Agent task packages (`package/`, `package.zip`) and import staging; task/import metadata lives in `mashforge-db.json`.
- Seed files (`data/seed/catalog.json`, `data/seed/games.json`) are read-only. Production ships one built-in test mashup (`mashforge-test-lab`) and 56 game records; if the catalog is missing, the catalog falls back to empty. On the next boot the seed files are picked up automatically.
- Demo bots (Maya, Ives, Tomas, Kital, Juno, Rook) and bot-hosted lobbies are **off by default**. Set `MASHFORGE_DEMO_BOTS=1` for automated tests or demos. On launch without that flag, any legacy bot profiles, bot lobbies, bot friends, bot requests, and bot DMs are removed from the local database while human data is preserved.

## Conventions

- Profile identity: `Authorization: Bearer <sessionToken>` on profile-scoped endpoints. Missing/invalid/expired/revoked tokens → `401 { error: { code: "UNAUTHENTICATED", message: "Authentication required" } }`. The client-supplied `x-profile-id` header is not accepted as identity. `GET/POST /api/profiles`, `/api/auth/login`, `/api/auth/local-claim`, `/api/health`, `/api/home`, `/api/catalog`, `/api/mashups/:slug`, `GET /api/lobbies`, `GET /api/lobbies/:id`, and `GET /api/arena/:id` work without a token. WebSocket clients authenticate with the `Sec-WebSocket-Protocol: mashforge, <sessionToken>` header; query-string tokens are not accepted.
- Errors: HTTP status + `{ error: { code, message } }`.
- JSON body limit `2mb` (except `/api/uploads/folder`, which accepts up to `200mb`); CORS enabled (reflects origin).
- IDs are `crypto.randomUUID()`; lobby codes are `adjective-animal-4char` (e.g. `turbo-toucan-ynb6`).

## REST API

### System & profiles

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | `{ ok, version, time }` |
| GET | `/api/profiles` | `{ profiles }` — local (non-bot) profiles |
| POST | `/api/profiles` | `{ name, handle?, password?, avatarColor?, avatarEmoji?, bio? }` → `201 { profile, sessionToken, expiresAt, session, hasPassword }`. From a non-loopback address a password of at least 8 characters is required. |
| POST | `/api/auth/login` | `{ handle, password, deviceName? }` → `{ profile, sessionToken, expiresAt, session, hasPassword }` |
| POST | `/api/auth/logout` | revokes the current session → `{ ok }` |
| GET | `/api/auth/session` | `{ profile, session, hasPassword }` |
| POST | `/api/auth/password` | `{ currentPassword?, newPassword }` → `{ ok, hasPassword }`; revokes other sessions |
| GET | `/api/auth/sessions` | `{ sessions }` with device metadata and current-session marker |
| DELETE | `/api/auth/sessions/:id` | revokes one session → `{ ok }` |
| POST | `/api/auth/sessions/revoke-others` | revokes every other session → `{ ok, revoked }` |
| POST | `/api/auth/local-claim` | local-only claim for a legacy profile with no auth record; rejects forwarded/tunneled, cross-site, and non-loopback-origin requests → `{ profile, sessionToken, expiresAt, session, hasPassword: false }` |
| GET | `/api/me` | `{ profile, settings, notifications }` |
| PATCH | `/api/me` | update `name`, `handle`, `avatarColor`, `avatarEmoji`, `bio` → `{ profile }` |
| PATCH | `/api/settings` | partial `Settings` (values validated/clamped) → `{ settings }` |

### Discovery

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/home` | `HomeData`: `featured`, `picks`, `new`, `multiplayer`, `games`, `stats` |
| GET | `/api/catalog` | query: `search`, `game`, `sort=popular\|new\|rating\|az`, `multiplayer=1`, `genre`, `limit` (1–100), `offset` → `{ items, total }` |
| GET | `/api/mashups/:slug` | `{ mashup, related, lobbies }` (live mashups only; drafts 404) |

### Games & library

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/games` | `{ games, installedCount }` — catalog merged with detected/manual/demo installs |
| GET | `/api/library/games` | `{ games, launchers, counts }` — unified library with launcher metadata, install status, compatibility, and projects |
| GET | `/api/library/launchers` | `{ launchers }` — Steam/Epic launcher state, libraries, missing counts, notes, errors |
| POST | `/api/library/scan` | re-scans Steam/Epic/GOG/Riot/Xbox via `scanLibrary` → `{ games, detected, demo, launchers }` |
| POST | `/api/library/steam/scan` | re-scan Steam only → `{ launchers, library }` |
| POST | `/api/library/steam/libraries` | `{ path }` add a manual Steam library folder → `201 { launchers, library }` |
| DELETE | `/api/library/steam/libraries` | `{ path }` remove a manual Steam library folder → `{ launchers, library }` |
| POST | `/api/library/epic/scan` | re-scan Epic only → `{ launchers, library }` |
| POST | `/api/library/epic/manifests` | `{ path }` add a manual Epic manifest folder → `201 { launchers, library }` |
| DELETE | `/api/library/epic/manifests` | `{ path }` remove a manual Epic manifest folder → `{ launchers, library }` |
| POST | `/api/library/games` | `{ slug?, name?, path?, launcher?, installStatus? }` manual install → `201 { game }` |
| DELETE | `/api/library/games/:slug` | remove manual/detected/demo install → `{ ok }` |
| GET | `/api/library` | `{ installs, favorites, recent }` (reconciles `update_available`) |
| POST | `/api/library/:slug/install` | `202 { install }`; idempotent if installing/installed at same version; `update_available` if version differs |
| POST | `/api/library/:slug/update` | re-runs install at the current version → `202 { install }` |
| POST | `/api/library/:slug/uninstall` | cancels job, removes staging folder + record → `{ ok }` |
| POST | `/api/library/:slug/favorite` | `{ favorite: boolean }` (omit to toggle) → `{ favorites }` |
| POST | `/api/library/:slug/launch` | `{ lobbyId? }` → `{ mode: "game" \| "blocked" \| "arena", arenaId?, lobbyId?, reason? }`; real-mod mashups launch the game or report a blocked reason, catalog mashups use Arena; updates `recent` when installed |

Install jobs scale recipe step durations to ~2.6–3.8s and emit WS `install:progress` (0–100) followed by `install:done` and an `install` notification.

### Create

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/create/instructions` | `{ gameSlugs, mode: "mod"\|"mash", brief?, remixOf? }` → `CreateInstructions` |
| POST | `/api/create/drafts` | `DraftInput` → `201 { mashup }` (`source: "local"`, `status: "draft"`, `userCreated: true`) |
| GET | `/api/my-mashups` | `{ items }` — the caller's local drafts + published mashups |
| POST | `/api/my-mashups/:slug/publish` | moves draft to `status: "live"` (appears in Discover/catalog) → `{ mashup }` |
| DELETE | `/api/my-mashups/:slug` | removes local mashup and closes its lobbies → `{ ok }` |

### Mod projects & adapters

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/adapters` | `{ adapters }` — supported game adapters, capabilities, support levels, and 1.3 creation templates |
| GET | `/api/adapters/compatibility` | query: `gameSlug`, `projectId?` → `{ compatibility }` — per-game adapter compatibility, template notes, issues/warnings |
| GET | `/api/projects` | `{ projects }` for the caller |
| POST | `/api/projects` | `{ name, gameSlug, description?, brief?, version?, templateId?, modType? }` → `201 { project }` (scaffolds the selected template or adapter default) |
| POST | `/api/projects/import` | `{ gameSlug, name?, archivePath?, archiveBase64?, installRoot?, adapterId? }` → `201 { project }` |
| GET | `/api/projects/:id` | `{ project, install }` — project detail with files, manifest, revisions, history, release artifacts, verification summary |
| PATCH | `/api/projects/:id` | update `name`, `description`, `version`, `changelog`, `tags`, `gameVersion`, `loader`, `license`, `sourceUrl`, `compatibility`, `buildConfig`, `dependencies` → `{ project }` |
| DELETE | `/api/projects/:id` | removes project files → `{ ok }` |
| GET | `/api/projects/:id/files` | query: `path` → `{ path, content, sizeBytes }` (file content) |
| PUT | `/api/projects/:id/files` | `{ path, content }` → `{ project }` |
| DELETE | `/api/projects/:id/files` | query: `path` → `{ project }` |
| POST | `/api/projects/:id/validate` | `{ ok, errors, warnings, compatibility, conflicts }` |
| POST | `/api/projects/:id/build` | builds adapter output (deterministic zip / dotnet build / source zip / overlay) → `{ ok, log, artifacts }` |
| POST | `/api/projects/:id/install` | installs into configured game folder with backup → `{ install, project }` |
| POST | `/api/projects/:id/uninstall` | restores backup / removes installed files → `{ ok }` |
| POST | `/api/projects/:id/enable` | re-enables a disabled install → `{ install, project }` |
| POST | `/api/projects/:id/disable` | disables without uninstalling → `{ install, project }` |
| POST | `/api/projects/:id/launch` | launches the real game/launcher → `{ launch: LaunchResult }` |
| POST | `/api/projects/:id/publish` | creates a local live `Mashup` linked to the project → `{ mashup, project }` |
| GET | `/api/projects/:id/export` | downloads project zip |
| GET | `/api/projects/:id/artifacts` | query: `path` → release artifact bytes with `x-mashforge-sha256` |
| POST | `/api/projects/:id/rollback` | `{ revisionId }` → `{ project }` |
| GET | `/api/mods/installed` | `{ installs }` for the caller |
| PATCH | `/api/library/games/:slug` | `{ executablePath?, modsDir?, steamAppId?, installPath?, launcher?, installStatus? }` → `{ game }` |

Project detail includes `files`, `revisions` (snapshots), `history` (lifecycle events), `releaseArtifacts`, and `lastVerification`; there is no separate `/history` route. `GET /api/projects/:id/files?path=` returns file content; `GET /api/projects/:id` returns the full project detail.

### Uploads

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/uploads/inspect` | raw bytes; headers `x-file-name`, optional `x-game-slug`, `x-adapter-id`, `x-install-root`, `x-project-id` → `201 { inspection }` |
| POST | `/api/uploads/folder` | JSON `{ name, files: [{ path, base64 }], gameSlug?, adapterId?, installRoot?, projectId? }` (200 MB limit) → `201 { inspection }` |
| POST | `/api/uploads/:id/commit` | `{ gameSlug, adapterId?, name?, installRoot?, mode?: "new-project" \| "add-to-project", projectId? }` → `201 { project, mode, addedFiles? }` |
| DELETE | `/api/uploads/:id` | discard staged upload → `{ ok }` |

Inspection detects MashForge project archives, Minecraft resource packs (`pack.mcmeta`), SMAPI mods (`manifest.json`), generic archives, single textures/configs/localization files, folders, and unsupported files with a safe fallback. It reports archive entries, warnings, errors, duplicate projects (SHA-256 or name), executable/script flags, and SHA-256. Limits: 200 MB upload, 100 MB archive/folder, 2000 entries. Uploaded executables/scripts are stored but never executed automatically.

### External agents (bring your own agent)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/agents` | `{ agents, builtin, defaultAgentId, assignments, detected }` |
| POST | `/api/agents/detect` | `{ detected }` — installed CLIs with capabilities and default args |
| POST | `/api/agents` | `{ kind, name?, executable?, argsTemplate?, instructionStyle?, instructionFile?, workingDir?, model?, provider?, env?, capabilities? }` → `201 { agent }` |
| PATCH | `/api/agents/:id` | update agent; changing executable/args/instruction style resets approval → `{ agent }` |
| DELETE | `/api/agents/:id` | remove agent and reset assignments/default → `{ ok }` |
| POST | `/api/agents/:id/approve` | `{ fileAccess: true, shell?: boolean }` records executable SHA-256 → `{ agent }` |
| POST | `/api/agents/:id/test` | requires approval + matching hash; runs `--version` → `{ ok, message, version?, executablePath?, executableHash?, capabilities? }` |
| POST | `/api/agents/default` | `{ agentId }` → `{ defaultAgentId }` |
| POST | `/api/projects/:id/agent/assign` | `{ agentId }` → `{ assignment }` |

### AI providers & agent

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/ai/providers` | `{ providers }` for the caller (API keys masked) |
| POST | `/api/ai/providers` | `{ name, kind: "openai" \| "anthropic" \| "ollama" \| "lmstudio" \| "openai-compatible", baseUrl, model, apiKey?, contextLimit?, timeoutMs?, maxRetries?, workspaceAccess? }` → `201 { provider }` |
| PATCH | `/api/ai/providers/:id` | update provider fields → `{ provider }` |
| DELETE | `/api/ai/providers/:id` | → `{ ok }` |
| POST | `/api/ai/providers/:id/test` | tests connectivity/model → `{ ok, text, latencyMs, errorKind?, errorCode?, suggestion?, fallbackProviderId?, fallbackProviderName?, copyToAgentAvailable? }` |
| GET | `/api/ai/models` | query: `providerId?` or `kind`/`baseUrl` → `{ result: AIModelDiscoveryResult }` (models, errorKind, suggestion) |
| GET | `/api/ai/providers/:id/models` | discovers models for one provider → `{ result }` |
| GET | `/api/ai/settings` | `{ settings }` (default provider, permissions, max iterations, default agent, fallback provider, allowFallback, defaultRole) |
| PATCH | `/api/ai/settings` | update agent settings → `{ settings }` |
| GET | `/api/projects/:id/agent/runs` | `{ runs }` |
| POST | `/api/projects/:id/agent/runs` | `{ prompt, providerId?, agentId?, role? }` → `202 { run }`; chooses built-in or external agent; streams WS `agent:update` |
| POST | `/api/ai/runs/:id/cancel` | cancels an in-flight built-in or external run → `{ run }` |
| POST | `/api/ai/runs/:id/review` | `{ action: "accept" \| "reject" }` for external runs; reject rolls back the pre-run snapshot → `{ run }` |
| GET | `/api/ai/runs` | query: `projectId?` → `{ runs }` |

Provider error classification: `auth`, `quota`, `rate-limit`, `unavailable`, `model`, `context`, `timeout`, `network`, `invalid-response`, `unknown`. Fallback only occurs when `fallbackProviderId` is configured and `allowFallback` is true; MashForge never silently switches to a paid provider. `workspaceAccess` controls whether the built-in agent can write project files (`project`), only read (`read-only`), or not access the workspace (`none`). `contextLimit` trims conversation history to the configured budget; `timeoutMs` and `maxRetries` apply to provider requests.

### Agent Bridge / Copy to Agent (1.3)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/agent-bridge` | `{ tasks, imports, roles, modes, instructionsVersion }` for the caller |
| GET | `/api/agent-bridge/roles` | `{ roles }` — Researcher, Designer, Developer, Tester, Reviewer |
| GET | `/api/projects/:id/agent-bridge/tasks` | `{ tasks }` for a project |
| POST | `/api/projects/:id/agent-bridge/tasks` | `{ title?, prompt, role?, mode?: "complete" \| "instructions-only" \| "selected", files?, includeContext?, agentLabel?, notes? }` → `201 { task }`; builds package + zip |
| GET | `/api/agent-bridge/tasks/:id` | `{ task }` detail with `packageFiles`, `instructionsMarkdown`, `exportUrl`, `imports` |
| POST | `/api/agent-bridge/tasks/:id/regenerate` | rebuilds package from current project files → `{ task }` |
| GET | `/api/agent-bridge/tasks/:id/export` | zip download |
| DELETE | `/api/agent-bridge/tasks/:id` | delete task/package → `{ ok }` |
| POST | `/api/agent-bridge/tasks/:id/imports` | `{ archiveBase64?, fileName?, files?: [{ path, base64?, content? }], reportText? }` → `201 { import }` preview |
| GET | `/api/agent-bridge/imports` | query: `projectId?`, `taskId?` → `{ imports }` |
| GET | `/api/agent-bridge/imports/:id` | `{ import }` |
| POST | `/api/agent-bridge/imports/:id/accept` | `{ files?, acceptAll?, acceptRisky?, rejectFiles? }` → `{ import, project }`; snapshots before applying |
| POST | `/api/agent-bridge/imports/:id/reject` | `{ files? }` → `{ import }` |
| POST | `/api/agent-bridge/imports/:id/rollback` | restores snapshot → `{ import, project }` |

Import preview compares returned files with the task baseline and current project, detects `added`/`modified`/`deleted`/`renamed`/`unchanged`/`missing`/`conflict`, flags executables and suspicious scripts, rejects unsafe paths, and never executes imported files. See `docs/AGENT-BRIDGE.md`.

### Verification (1.3)

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/projects/:id/verify` | `{ install?, uninstall?, launch?, notes? }` → `{ report }` |
| GET | `/api/projects/:id/verifications` | `{ reports }` newest first |
| GET | `/api/projects/:id/verifications/latest` | `{ report }` or `null` |
| POST | `/api/projects/:id/verifications/manual` | `{ stage: "launch" \| "behavior" \| "install" \| "build" \| "other", status: "passed" \| "failed" \| "blocked" \| "not-tested", notes, evidence? }` → `{ report }` |
| GET | `/api/verifications/:id` | `{ report }` |

Stages: `structure`, `dependencies`, `build`, `integrity`, `install`, `preserve`, `launch`, `behavior`, `uninstall`. Stage statuses: `passed`, `warning`, `failed`, `blocked`, `skipped`, `not-tested`. Overall status: `verified`, `partial`, `blocked`, `failed`, `not-tested`; flags: `buildVerified`, `installationVerified`, `launchVerified`, `inGameVerified`. Reports persist in `verificationReports`, attach to `project.lastVerification`/`verificationSummary`, and emit WS `verification:update`. See `docs/VERIFICATION.md`.

### Mod management (1.2)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/mods/status` | query: `gameSlug?` → `{ entries, conflicts, duplicates, dependencyGraph, loadOrder, games }` |
| GET | `/api/mods/load-order` | query: `gameSlug` → `{ gameSlug, supportsLoadOrder, order, reason? }` |
| PUT | `/api/mods/load-order` | `{ gameSlug, order: string[] }` → updated load order; adapters without load order return a clear error |
| POST | `/api/mods/conflicts/resolve` | `{ gameSlug, conflictId, action: "keep-winner" \| "disable-loser" }` → `{ state, resolved }` |

### Multi-agent orchestration (1.2)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/orchestrations` | query: `projectId?` → `{ orchestrations }` |
| POST | `/api/projects/:id/orchestrations` | `{ title?, prompt, agentId?, role?, tasks?: [{ title?, prompt, agentId?, role?, mode? }], autoSplit? }` → `201 { orchestration }`; task `mode` can be `agent` or `copy-to-agent` (or `agentId: "copy-to-agent"`) |
| GET | `/api/orchestrations/:id` | `{ orchestration }` with tasks, diffs, review/merge state |
| POST | `/api/orchestrations/:id/tasks/:taskId/review` | `{ action: "accept" \| "reject", files? }` → `{ orchestration }` |
| POST | `/api/orchestrations/:id/tasks/:taskId/bridge` | ensures a Copy to Agent bridge task exists for the orchestration task → `{ orchestration }` |
| POST | `/api/orchestrations/:id/merge` | `{ taskIds?, files?, strategy: "fail-on-conflict" \| "last-wins" }` → `{ orchestration }`; snapshots the primary project first |
| POST | `/api/orchestrations/:id/rollback` | rolls the primary project back to the pre-merge snapshot → `{ orchestration }` |
| POST | `/api/orchestrations/:id/tasks/:taskId/retry` | retries a failed/cancelled task → `{ orchestration }` |
| POST | `/api/orchestrations/:id/cancel` | cancels queued/running tasks → `{ orchestration }` |

Orchestration tasks can use specialized roles and Copy to Agent mode. Accepted bridge imports complete the orchestration task, set review to pending, and move the orchestration to `review`; review/merge/rollback then work like external-agent tasks.

### Mod catalog (1.2)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/mod-catalog` | query: `search`, `game`, `loader`, `category`, `tag`, `author`, `sort=trending\|recently-updated\|recently-published\|name\|downloads` → `{ listings, filters }` |
| GET | `/api/mod-catalog/history` | `{ downloads }` for the caller |
| POST | `/api/mod-catalog/publish` | `{ projectId, listingId?, name?, description?, changelog?, gameVersion?, modVersion?, loader?, tags?, categories?, screenshots?, previewImage?, installInstructions?, compatibility?, sourceUrl?, license?, releaseNotes?, visibility? }` → `201 { listing }` |
| GET | `/api/mod-catalog/:slug` | `{ listing }`; private listings are owner-only |
| POST | `/api/mod-catalog/:slug/unpublish` | `{ listing }` |
| DELETE | `/api/mod-catalog/:slug` | removes listing and archive → `{ ok }` |
| POST | `/api/mod-catalog/:slug/favorite` | `{ favorite?: boolean }` → `{ favorite, listing }` |
| GET | `/api/mod-catalog/:slug/download` | zip bytes + `x-mashforge-sha256`; verifies archive hash before sending; increments downloads |
| POST | `/api/mod-catalog/:slug/install` | installs listing as a new project for the caller → `201 { project, listing }` |
| POST | `/api/mod-catalog/:slug/verify` | verifies the stored archive SHA-256 against the listing metadata → `{ verification }` |

### Collaboration (1.2)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/collab/sessions` | `{ sessions }` for sessions the caller belongs to |
| POST | `/api/projects/:id/collab` | `{ title? }` → `{ session }`; owner creates or member reads |
| GET | `/api/projects/:id/collab` | `{ session }`; members only |
| GET | `/api/projects/:id/collab/sync` | `{ sync }` — session version, files, project updated time |
| POST | `/api/projects/:id/collab/invite` | `{ handle?, profileId?, role: "editor" \| "reviewer" \| "viewer" }` → `{ session }`; owner only |
| PATCH | `/api/projects/:id/collab/members/:memberId` | `{ role }` → `{ session }`; owner only |
| DELETE | `/api/projects/:id/collab/members/:memberId` | removes member → `{ session }`; owner only |
| POST | `/api/projects/:id/collab/proposals` | `{ title, description?, files: [{ path, content?, base64?, delete? }] }` → `201 { proposal }`; owner/editor |
| POST | `/api/collab/proposals/:id/review` | `{ action: "approve" \| "reject", note? }` → `{ proposal }`; owner/reviewer |
| POST | `/api/collab/proposals/:id/apply` | snapshots project, applies approved proposal → `{ proposal, project }`; owner/editor |
| POST | `/api/collab/proposals/:id/withdraw` | author withdraws pending proposal → `{ proposal }` |

### Library and network additions (1.2)

| Method | Path | Notes |
| --- | --- | --- |
| PATCH | `/api/library/games/:slug/favorite` | `{ favorite?: boolean }` → `{ game }` |
| GET | `/api/library/games` | supports `filter=favorites\|partial\|importable\|unsupported` and `sort=support` |
| GET | `/api/network/diagnostics` | connection diagnostics: host, port, LAN/public URL, tunnel/TURN configuration, online counts |

### Lobbies (MashForge Net)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/lobbies` | query: `mashup`, `visibility=public\|private` → `{ lobbies: LobbySummary[] }` |
| POST | `/api/lobbies` | `{ mashupSlug, name?, visibility?, maxPlayers?, region?, voiceEnabled? }` → `201 { lobby }` (private by default, maxPlayers clamped to `[2, mashup.multiplayer.maxPlayers]`) |
| POST | `/api/lobbies/join` | `{ code? , lobbyId? }` → `{ lobby }`; errors `LOBBY_LOCKED` (403), `LOBBY_FULL` (409), `LOBBY_PLAYING` (409) |
| GET | `/api/lobbies/:id` | by id or code → `{ lobby }` |
| POST | `/api/lobbies/:id/leave` | host leaving transfers host; empty lobby closes → `{ ok }` |
| POST | `/api/lobbies/:id/ready` | `{ ready }` → `{ lobby }` |
| POST | `/api/lobbies/:id/start` | host only → `{ lobby, arenaId?, mode: "arena" \| "game", reason? }`; broadcasts `lobby:started` |
| POST | `/api/lobbies/:id/kick` | host only, `{ playerId }` → `{ lobby }` |
| PATCH | `/api/lobbies/:id` | host only: `visibility`, `locked`, `name`, `maxPlayers` → `{ lobby }` |
| POST | `/api/lobbies/:id/chat` | `{ text }` (max 200 chars) → `201 { message }`; bots reply after ~1.5s |
| POST | `/api/lobbies/:id/voice` | `{ inVoice, muted?, deafened? }` → `{ lobby }` |
| POST | `/api/lobbies/:id/invite` | `{ friendId }` → `{ ok }`; emits `lobby:invited` + notification |

### Friends, DMs, notifications

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/friends` | `{ friends, requests, suggestions }` |
| POST | `/api/friends/request` | `{ handle }` → `201 { request }`; bots auto-accept after ~1.2s; pending incoming requests are auto-accepted |
| POST | `/api/friends/requests/:id/accept` | → `{ friend }` |
| POST | `/api/friends/requests/:id/decline` | → `{ ok }` |
| DELETE | `/api/friends/:id` | → `{ ok }` |
| GET | `/api/dm/:friendId` | `{ messages }` (marks incoming as read) |
| POST | `/api/dm/:friendId` | `{ text }` → `201 { message }`; bots reply after ~1.5s |
| GET | `/api/notifications` | `{ notifications }` |
| POST | `/api/notifications/read` | `{ ids? }` (omit to mark all) → `{ ok }` |

### Arena

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/arena/solo` | `{ mashupSlug }` → `201 { arenaId, state }` (player + 3 bots) |
| GET | `/api/arena/:id` | `{ state }` |
| POST | `/api/arena/:id/input` | `{ input: ArenaInput }` → `{ ok }` |
| POST | `/api/arena/:id/restart` | resets scores/orbs/timers → `{ state }` |
| POST | `/api/arena/:id/leave` | removes player; stops the loop when no humans remain → `{ ok }` |

Arena rules: 1600×900 world, speed 260 px/s, dash 2.2× for 180 ms with 1.6 s cooldown, 14 orbs (11 blue = 1 pt, 3 gold = 3 pts) that respawn on collect, 3 s countdown, 180 s match, 20 Hz simulation (10 Hz broadcast above 32 players), ended arenas cleaned up after 2 minutes.

## WebSocket (`/ws`)

Connect to `ws://<host>:<port>/ws?profileId=<id>` (or connect bare and send `{ "type": "hello", "profileId": "<id>" }`). On connect the server sends `hello` and `lobby:list`.

Client → server (`WsClientEvent`): `hello`, `lobby:subscribe`, `lobby:unsubscribe`, `arena:input`, `arena:leave`, `voice:join`, `voice:leave`, `voice:signal`, `voice:speaking`, `ping`.

Server → client (`WsServerEvent`): `hello`, `lobby:update`, `lobby:list`, `lobby:chat`, `lobby:started`, `lobby:closed`, `lobby:invited`, `install:progress`, `install:done`, `friend:update`, `dm:message`, `notification`, `arena:state`, `arena:ended`, `agent:update`, `voice:peers`, `voice:signal`, `voice:state`, `presence:update`, `pong`.

- `lobby:update` / `lobby:chat` / `lobby:started` / `lobby:closed` go to lobby subscribers plus every player's sockets. `lobby:started` carries `mode: "arena" | "game"` and, for real-game sessions, the launch details or blocked reason.
- `agent:update` streams agent run status, steps, tool calls, and final result to the run owner's sockets.
- `lobby:list` is broadcast to all sockets on every lobby change.
- `arena:state` is sent to arena participants (solo owner, lobby players, and any profile that sent `arena:input`); `arena:ended` is sent once when the match ends.
- Voice: `voice:join` adds the profile to the lobby's voice set and sends `voice:peers` (other voice ids) to each member; `voice:signal` is relayed to the target profile as `{ type: "voice:signal", from, to, data }`; `voice:leave` removes the member and updates peers; `voice:speaking` broadcasts `voice:state`.
- Presence: `presence:update` is broadcast on connect, disconnect, lobby join, and lobby leave.
- 1.2 events: `mod:update` (`{ gameSlug }`), `orchestration:update` (`{ orchestration }`), and `collab:update` (`{ session, proposal? }`) are sent to the owning profile; catalog changes broadcast `mod:update`.
- 1.3 events: `agent-bridge:update` (`{ taskId?, importId?, projectId? }`) and `verification:update` (`{ report }`) are sent to the owning profile.

## Source layout

| File | Responsibility |
| --- | --- |
| `server/index.ts` | `startServer`, Express app, CORS, JSON, static SPA fallback, error handler, graceful close, auto-start |
| `server/routes.ts` | All REST endpoints, validation, bot timers, friend/DM/notification helpers |
| `server/store.ts` | JSON DB, atomic debounced persistence, profiles, catalog, installs, social, library state |
| `server/seed.ts` | Seed file loading + normalization (catalog.json / games.json) with fallback |
| `server/fallbackSeed.ts` | Built-in fallback catalog/games, bot profiles, lobby/bot chat constants |
| `server/gameScan.ts` | Windows game detection (Steam, Epic, GOG, Riot, Xbox) + demo/manual merge, launcher metadata, missing installs |
| `server/launchers/` | Read-only Steam/Epic discovery: `steam.ts`, `epic.ts`, `index.ts`, shared types |
| `server/uploads.ts` | Local upload staging, archive/folder inspection, duplicate detection, executable warnings, safe fallback, commit/discard |
| `server/agents/contract.ts` | Shared 10-section MashForge Task Contract and instruction-style renderers |
| `server/agents/registry.ts` | Agent definitions, executable resolution, capability detection, spawn/version helpers |
| `server/agents/manager.ts` | External agent CRUD, approval/integrity, assignment, runs, cancellation, review/rollback |
| `server/agents/orchestrator.ts` | Multi-agent orchestration: isolated task copies, per-task agents/roles/Copy to Agent mode, review, merge/conflict/rollback/retry/cancel |
| `server/agents/roles.ts` | Specialized role definitions (Researcher, Designer, Developer, Tester, Reviewer) |
| `server/agentBridge.ts` | Copy to Agent packages, import preview, selective accept, rollback |
| `server/verification.ts` | Stage-by-stage verification reports and manual verification |
| `server/lobbies.ts` | Lobby manager, bot lobbies, chat, voice sets, host transfer, summaries, broadcasts |
| `server/arena.ts` | Server-authoritative 20 Hz arena simulation, bots, orbs, dash, restart, cleanup |
| `server/installs.ts` | Async install jobs, staging files, progress/done events, update/uninstall |
| `server/create.ts` | Create-with-AI instructions generator and draft mashup builder |
| `server/mods.ts` | Real mod projects: templates, scaffold, import, file editing, metadata/lifecycle, validation, build, release artifacts, install/backup/restore, enable/disable, launch, publish, export, history/rollback |
| `server/adapters/` | Game adapters: `minecraft-resourcepack`, `stardew-smapi`, `bethesda-data`, `witcher3-mods`, `cyberpunk2077`, `bg3-pak`, `bepinex-plugins`, `gmod-addon`, `gta5-scripts`, `terraria-tmodloader`, `generic-overlay`, `unsupported-content-restricted` |
| `server/modManager.ts` | Mod status, dependencies/graph, duplicates, conflicts, load order, conflict resolution |
| `server/modCatalog.ts` | Self-hosted catalog publish/search/download/hash verify/favorite/history/install/unpublish/delete |
| `server/collab.ts` | Collaboration sessions, roles, proposals, review/apply, snapshots, sync |
| `server/ai.ts` | AI provider CRUD/test (OpenAI-compatible, Anthropic, Ollama, LM Studio), model discovery, error classification, explicit fallback, context/timeout/retry/workspace access, and tool-using coding agent runs |
| `server/rateLimit.ts` | In-memory API rate limiter |
| `server/library.ts` | Shared profile game-library resolution |
| `server/ws.ts` | WebSocket hub, subscriptions, presence, voice signaling relay, broadcast helpers, per-IP connection cap |
| `server/http.ts` | `HttpError`, validation/format helpers, Express request typing |
| `server/__tests__/api.test.ts` | End-to-end API/WS/arena/scan tests (`node:test`) |
| `server/__tests__/mods.test.ts` | Real mod project, adapter, AI agent, import, and lobby restart-recovery tests |
| `server/__tests__/v11.test.ts` | Steam/Epic discovery, uploads, external agents/approval/integrity/review/rollback, stdin/cancellation, contract styles, agent detection/assignment |
| `server/__tests__/v12.test.ts` | 1.2 capability matrix, new adapters, upload detection, orchestration, catalog, collaboration, library/network state |
| `server/__tests__/v13.test.ts` | 1.3 Agent Bridge packages/import/accept/rollback, verification stages/manual records, provider upgrades/fallback, templates, metadata/artifacts/reproducible builds, orchestration roles + Copy to Agent, catalog metadata/hash verification |
| `server/__tests__/v14.test.ts` | 1.4 network authentication, bearer sessions, login lockout, session revocation, password changes, cross-profile authorization, loopback/network profile creation rules, launch observation, evidence-gated manual verification, and Witcher 3 settings resolution |
