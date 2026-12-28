# AUDIT-2 — Mod Creation and Game Verification

**Objective:** Prove MashForge can produce working mods, not merely manage files.

- Audit version: 1.0.0
- Mandatory from: 1.4.0
- Checks: 10
- Requires real second device: no

## Evidence requirements

- Automated test logs with test names and pass/fail results.
- Build artifact hashes and reproducibility evidence.
- Installation, backup, restoration, and uninstall file hashes.
- Real game launch and in-game observation evidence; never infer one verification flag from another.

## Release rule

Never infer buildVerified, installationVerified, launchVerified, or inGameVerified from another flag.

## Checks

| ID | Check | Automation | Required evidence |
| --- | --- | --- | --- |
| 2.1 | Project scaffolding | automated | test-report |
| 2.2 | Source integrity | automated | test-report |
| 2.3 | Dependency resolution | automated | test-report |
| 2.4 | Build reproducibility | automated | test-report |
| 2.5 | Artifact integrity and SHA-256 | automated | test-report |
| 2.6 | Installation correctness | automated | test-report |
| 2.7 | Original game-file preservation | automated | test-report |
| 2.8 | Actual game launch | manual | environment, log, screenshot |
| 2.9 | In-game behavior | manual | screenshot, note, log |
| 2.10 | Uninstall and restoration | automated | test-report |

### 2.1 — Project scaffolding

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run the server test suite covering template creation and real project scaffolding.

**Pass criteria:** Template and real-project scaffolding tests pass.

**Evidence hints:**
- server-tests.log

### 2.2 — Source integrity

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run the metadata/lifecycle test suite and verify project source files and metadata are tracked.

**Pass criteria:** Metadata, lifecycle history, and source-integrity assertions pass.

**Evidence hints:**
- server-tests.log

### 2.3 — Dependency resolution

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run adapter and metadata tests covering dependency/conflict resolution.

**Pass criteria:** Dependency and conflict-resolution assertions pass.

**Evidence hints:**
- server-tests.log

### 2.4 — Build reproducibility

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run the reproducible-build test and compare artifact hashes across repeated builds.

**Pass criteria:** Repeated builds produce identical artifact hashes.

**Evidence hints:**
- server-tests.log
- Build artifact hashes

### 2.5 — Artifact integrity and SHA-256

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run artifact and catalog hash-verification tests.

**Pass criteria:** Artifact SHA-256 values are computed and verified consistently.

**Evidence hints:**
- server-tests.log

### 2.6 — Installation correctness

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run template and real-project install tests and verify installed files.

**Pass criteria:** Installation places the expected files and records backup metadata.

**Evidence hints:**
- server-tests.log

### 2.7 — Original game-file preservation

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run adapter tests that verify unrelated game files and other mods are preserved.

**Pass criteria:** Unrelated game files and other mods remain unchanged.

**Evidence hints:**
- server-tests.log

### 2.8 — Actual game launch

- Mandatory: yes
- Automation: manual
- Requires real game: yes
- Required evidence types: environment, log, screenshot

**Procedure:** Launch the actual target game with the built mod installed and record game version, launch method, timestamps, and outcome.

**Pass criteria:** The real game launches successfully with the mod installed; launchVerified=true only after this observation.

**Evidence hints:**
- Game launch log
- Screenshot
- Game version

### 2.9 — In-game behavior

- Mandatory: yes
- Automation: manual
- Requires real game: yes
- Required evidence types: screenshot, note, log

**Procedure:** Observe the mod's behavior in the real game and record manual verification notes and evidence.

**Pass criteria:** Expected in-game behavior is observed and recorded; inGameVerified=true only after observation.

**Evidence hints:**
- In-game screenshot
- Verification notes
- Game log

### 2.10 — Uninstall and restoration

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run uninstall/restore tests across native and adapter projects.

**Pass criteria:** Uninstall removes mod files and restores original files as documented.

**Evidence hints:**
- server-tests.log
