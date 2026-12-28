# MashForge 1.4 — verification workflow

MashForge separates what it can prove automatically from what only a person can observe in the game. Installing files is never reported as proving a mod works.

## Stages

`POST /api/projects/:id/verify` runs these stages in order:

| Stage | What it checks | Automated |
| --- | --- | --- |
| `structure` | Manifest schema, adapter, template/mod type, file count, adapter validation errors, compatibility issues and warnings | yes |
| `dependencies` | Declared dependencies in `mashforge.mod.json`; missing required dependencies fail, missing optional dependencies warn, version mismatches warn | yes |
| `build` | Adapter build step; missing toolchains/game folders are reported as `blocked`, not `failed` | yes |
| `integrity` | Hashes project files, flags executables/suspicious scripts (never executes them), verifies release artifact SHA-256 values, checks manifest JSON | yes |
| `install` | Installs into the game folder, then verifies every installed file by SHA-256 | yes |
| `preserve` | Checks that pre-existing files were backed up before overwrite; no overwritten files is a warning, not a failure | yes |
| `launch` | Optionally requests the configured game/launcher launch. With `observeLaunch: true`, Windows process/window observation confirms the game process is running; if observation was requested and no process is observed, the stage is `blocked`. Launch proves only that the game started, not in-game behavior. | yes |
| `behavior` | In-game behavior; always `not-tested` until a person records manual verification | no |
| `uninstall` | Uninstalls, verifies install status is `restored`, and checks no newly installed files remain | yes |

## Stage statuses

- `passed` — the stage ran and its checks succeeded.
- `warning` — the stage ran with non-blocking findings (for example no pre-existing files needed backup, or compatibility warnings).
- `failed` — the stage ran and found a real failure (for example hash mismatch, missing installed file, build error not caused by a missing dependency).
- `blocked` — the stage could not run because a required tool, game folder, or adapter capability is missing (for example `dotnet`/SMAPI absent, no `.pak` for BG3, game folder not configured).
- `skipped` — the stage was not requested (for example `install: false`) or the adapter has no such step.
- `not-tested` — no automated check exists or the stage was not requested (launch/behavior by default).

## Overall status

- `verified` — build, installation, and in-game behavior are all verified (in-game behavior must be recorded manually).
- `partial` — at least one of build, installation, launch, or in-game behavior is verified, but not all of build + installation + in-game behavior.
- `blocked` — nothing failed, nothing was verified, and at least one stage is blocked.
- `failed` — any stage failed.
- `not-tested` — no stage passed, failed, or blocked.

The report also exposes four explicit booleans: `buildVerified`, `installationVerified`, `launchVerified`, and `inGameVerified`, plus a plain-language `summary` such as `Build verified; installation verified; launch not tested; in-game behavior not tested.`

## Manual verification

`POST /api/projects/:id/verifications/manual` records what a person observed:

```json
{
  "stage": "behavior",
  "status": "passed",
  "notes": "Enabled the pack in Minecraft and saw the renamed diamond item.",
  "evidence": "Observed in-game on 2026-12-26"
}
```

- Stages: `behavior`, `launch`, `install`, `build`, `other`.
- Statuses: `passed`, `failed`, `blocked`, `not-tested`.
- The manual record creates a new derived report that carries forward the latest automated stages, marks the recorded stage `automated: false`, and stores the notes/evidence.
- Manual verification never rewrites automated results for other stages.
- A manual `passed` record requires non-empty evidence; a pass without evidence is rejected.

## Launch observation

`POST /api/projects/:id/verify` accepts `observeLaunch: true`. On Windows, MashForge observes running processes and window titles for the launched game and records the observation in the launch stage details. If observation was requested but no matching process is observed, the launch stage is marked `blocked` with an explicit reason instead of `passed`. The Verify tab exposes the observe-launch option and requires evidence for manual passes.

## API

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/api/projects/:id/verify` | `{ install?, uninstall?, launch?, observeLaunch?, notes? }` → `{ report }` |
| GET | `/api/projects/:id/verifications` | `{ reports }` newest first |
| GET | `/api/projects/:id/verifications/latest` | `{ report }` or `null` |
| POST | `/api/projects/:id/verifications/manual` | `{ stage, status, notes, evidence? }` → `{ report }` |
| GET | `/api/verifications/:id` | `{ report }` |

Reports are persisted in `verificationReports` in `mashforge-db.json`, attached to `project.lastVerification` / `project.verificationSummary`, and recorded in project lifecycle history as `verification` events. WebSocket `verification:update` events notify the owning profile.

## UI

- Project workspace → **Verify** tab: run options, latest report with stage cards, manual verification form, and report history.
- Game Workspace and Mod Manager show the latest verification status and a quick **Verify** action (structure/build/integrity without installing).
- Project header shows a verification pill.

## Honest reporting

MashForge never reports a mod as working merely because files installed. A report with `installationVerified: true` and `inGameVerified: false` is `partial`, and the UI displays “In-game behavior not tested” until a person records an observation.
