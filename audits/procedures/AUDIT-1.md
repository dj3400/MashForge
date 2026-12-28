# AUDIT-1 — Family Beta Readiness

**Objective:** Prove MashForge is reliable enough to place on a second person's PC.

- Audit version: 1.0.0
- Mandatory from: 1.4.0
- Checks: 12
- Requires real second device: yes

## Evidence requirements

- Second physical Windows PC details: OS version/build, hardware, install path, timestamps.
- App version, installer/portable hash, game versions, and project identifiers.
- Logs, screenshots, and hashes for install, build, install-to-game, launch, in-game, restore, and uninstall steps.
- Explicit pass/fail/blocked/not-tested status for every check, with reproduction steps for failures.
- Final Family Beta readiness decision; no approval with unresolved critical failures or unverified mandatory tests.

## Release rule

No Family Beta approval with unresolved critical failures or unverified mandatory tests.

## Checks

| ID | Check | Automation | Required evidence |
| --- | --- | --- | --- |
| 1.1 | Clean installation on a separate physical Windows PC | manual | environment, log, screenshot |
| 1.2 | Game discovery and project creation | manual | environment, log, screenshot |
| 1.3 | Successful Copy to Agent workflow | manual | log, file, screenshot |
| 1.4 | Successful real mod creation and build | manual | log, hash, screenshot |
| 1.5 | Safe mod installation | manual | log, hash, screenshot |
| 1.6 | Correct restoration and uninstall | manual | log, hash, screenshot |
| 1.7 | Actual game launch with the mod installed | manual | environment, log, screenshot |
| 1.8 | In-game behavior manually verified and recorded | manual | screenshot, note, log |
| 1.9 | Two-PC collaboration | manual | environment, log, screenshot |
| 1.10 | Stable online connectivity | manual | log, metrics, screenshot |
| 1.11 | No unresolved critical crashes, data loss or destructive operations | mixed | test-report, log, review |
| 1.12 | Recovery and troubleshooting documentation | automated | docs |

### 1.1 — Clean installation on a separate physical Windows PC

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: environment, log, screenshot

**Procedure:** On a second physical Windows PC, run MashForge-Setup-<version>.exe, complete installation, launch MashForge, and record OS/build, installer SHA-256, install path, timestamps, and screenshots.

**Pass criteria:** Installer exits successfully, MashForge launches without a crash, protocol registration is present, and the data directory is created.

**Evidence hints:**
- Installer log
- Screenshot of running app
- Installer SHA-256
- Second PC OS build

### 1.2 — Game discovery and project creation

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: environment, log, screenshot

**Procedure:** On the second PC, scan Steam/Epic/manual game folders, create a real project from a template, and record detected games and created project files.

**Pass criteria:** At least one real game is discovered or manually added, a project is created, and project files exist in the expected location.

**Evidence hints:**
- Game scan results
- Project tree
- Screenshots

### 1.3 — Successful Copy to Agent workflow

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: log, file, screenshot

**Procedure:** Create a Copy to Agent package, run it with a real agent or local model, import the returned files, accept changes selectively, and verify project state.

**Pass criteria:** Package is complete, returned changes are previewed, selective acceptance works, and project state matches the accepted changes.

**Evidence hints:**
- Package manifest
- Agent output
- Import preview
- Accepted diff

### 1.4 — Successful real mod creation and build

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: log, hash, screenshot

**Procedure:** Create a native template project, validate it, build it, and record the build artifact SHA-256 and build log.

**Pass criteria:** Validation succeeds, build produces the expected artifact, and the artifact hash is recorded.

**Evidence hints:**
- Build log
- Artifact SHA-256
- Project metadata

### 1.5 — Safe mod installation

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: log, hash, screenshot

**Procedure:** Install the built mod into the real game folder with backups enabled; verify installed files and backup records; confirm no unexpected overwrites.

**Pass criteria:** Install completes, backups exist for touched files, installed files match the build artifact, and unrelated game files are unchanged.

**Evidence hints:**
- Install log
- Backup manifest
- Before/after hashes

### 1.6 — Correct restoration and uninstall

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: log, hash, screenshot

**Procedure:** Uninstall the mod and verify original files are restored, backups are handled as documented, and no unexpected files remain.

**Pass criteria:** Original game files match pre-install hashes, mod files are removed, and backup/restore records are accurate.

**Evidence hints:**
- Uninstall log
- Restored file hashes
- Directory listing

### 1.7 — Actual game launch with the mod installed

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Requires real game: yes
- Required evidence types: environment, log, screenshot

**Procedure:** Launch the actual game with the mod installed; record game version, launch method, timestamps, and result.

**Pass criteria:** The real game launches successfully with the mod installed and the launch is recorded as launchVerified=true only after observation.

**Evidence hints:**
- Game version
- Launch log
- Screenshot

### 1.8 — In-game behavior manually verified and recorded

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Requires real game: yes
- Required evidence types: screenshot, note, log

**Procedure:** Observe the mod behavior in-game, record manual verification notes and evidence in MashForge, and confirm inGameVerified=true only after observation.

**Pass criteria:** The expected in-game behavior is observed and recorded; inGameVerified is never inferred from build or installation success.

**Evidence hints:**
- In-game screenshot
- Verification notes
- Game log

### 1.9 — Two-PC collaboration

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: environment, log, screenshot

**Procedure:** Connect two independent installations, invite by handle, verify roles, proposals, review-before-apply, snapshot, and rollback; record both machines.

**Pass criteria:** Both machines connect, invitations and roles work, changes require review, snapshots/rollback work, and non-members are isolated.

**Evidence hints:**
- Both machine details
- Session log
- Screenshots from both PCs

### 1.10 — Stable online connectivity

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: log, metrics, screenshot

**Procedure:** Run a sustained online session across networks, recording duration, disconnects, reconnects, latency, and recovery behavior.

**Pass criteria:** Session remains usable for the documented duration, disconnects recover as documented, and metrics are recorded.

**Evidence hints:**
- Session duration
- Latency/reconnect metrics
- Logs

### 1.11 — No unresolved critical crashes, data loss or destructive operations

- Mandatory: yes
- Automation: mixed
- Requires real second device: yes
- Required evidence types: test-report, log, review

**Procedure:** Review automated test results, logs, and manual sessions for crashes, data loss, or destructive operations; record any failure with reproduction steps and severity.

**Pass criteria:** No unresolved critical crash, data-loss, or destructive-operation finding remains; any noncritical finding is documented and accepted.

**Evidence hints:**
- Server/arena test logs
- Manual session review
- Issue list

### 1.12 — Recovery and troubleshooting documentation

- Mandatory: yes
- Automation: automated
- Required evidence types: docs

**Procedure:** Verify recovery, backup/restore, troubleshooting, and release-audit documentation exists and matches the shipped behavior.

**Pass criteria:** Required documentation files exist and describe recovery/troubleshooting steps for the release.

**Evidence hints:**
- docs/RELEASE-CANDIDATE.md
- audits/README.md
- README.md
