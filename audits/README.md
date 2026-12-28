# MashForge Release Audits

MashForge releases from **1.4.0 onward** are gated by the mandatory audits in this folder. The audits are repeatable procedures with machine-readable checklists, results, schemas, and a release certification report. They are not marketing checklists: a blocked or untested check is never converted into a pass.

## Audit catalog

| Audit | Title | Mandatory from | Checks |
| --- | --- | --- | ---: |
| AUDIT-1 | Family Beta Readiness | 1.4.0 | 12 |
| AUDIT-2 | Mod Creation and Game Verification | 1.4.0 | 10 |
| AUDIT-3 | Universal Agent Interoperability | 1.4.0 | 12 |
| AUDIT-4 | Two-Device Collaboration and Hosting | 1.5.0 | 11 |
| AUDIT-5 | MashForge Net Multiplayer Capacity | 1.5.0 | 14 |
| AUDIT-6 | Knowledge Core Governance | 1.5.0 | 17 |
| AUDIT-7 | Knowledge Core Regression and Reliability | 1.6.0 | 15 |
| AUDIT-8 | Security, Recovery and Release Integrity | 1.4.0 | 16 |
| AUDIT-9 | Release Certification | 1.4.0 | 13 |

Procedures are generated from the checklists into [`procedures/`](procedures/). The source of truth is [`checklists/`](checklists/) and [`release-gates.json`](release-gates.json).

## Release gate table

| Release | Mandatory audits |
| --- | --- |
| 1.4.0 | AUDIT-1, AUDIT-2, AUDIT-3, AUDIT-8, AUDIT-9 |
| 1.5.0 | AUDIT-2, AUDIT-4, AUDIT-5, AUDIT-6, AUDIT-8, AUDIT-9 |
| 1.6.0 | AUDIT-6, AUDIT-7, AUDIT-8, AUDIT-9 |
| 1.7.0 | AUDIT-4, AUDIT-5, AUDIT-6, AUDIT-7, AUDIT-8, AUDIT-9 |
| 1.8.0 | All audits, including Family Beta certification |

Family Beta cannot be declared ready until Audit 1 passes on a real second device and all mandatory 1.4.0 release audits pass. The 1.8.0 gate also requires the remaining mandatory audits for that release.

## Release states

Only these release states are allowed:

| State | Meaning |
| --- | --- |
| `PASS` | All mandatory checks passed, with no known limitations or outstanding risks. |
| `CONDITIONAL` | All mandatory checks passed; noncritical limitations or outstanding risks are documented and explicitly accepted with `acceptedBy`, `acceptedAt`, and `reason`. |
| `BLOCKED` | A mandatory requirement is unverified, blocked, not tested, missing, or has a noncritical failure. |
| `FAILED` | A critical failure or regression prevents release. |

Audit result statuses are `passed`, `failed`, `blocked`, and `not-tested`. A release certification is `FAILED` only for a critical failure; a noncritical failure or any blocked/not-tested mandatory check produces `BLOCKED`.

## Workflow

1. **Inspect the gate and procedures**

   ```bash
   npm run audit:list
   npm run audit:docs
   ```

2. **Initialize a result** (optional; `run` creates one if missing)

   ```bash
   npm run audit:init -- --audit AUDIT-2 --release 1.4.0
   ```

3. **Run automated checks**

   ```bash
   npm run audit:run -- --audit AUDIT-2 --release 1.4.0
   ```

   Automated checks run the mapped server tests, local model probe, artifact hash/signing checks, and docs checks. Manual/real-device checks remain `blocked` or `not-tested` until evidence is supplied or the result JSON is updated.

4. **Complete manual and real-device checks**

   Edit the result JSON under `audits/results/<release>/AUDIT-N.json`. Every passed check needs evidence with the required evidence types. Failed checks need `severity` and `reproductionSteps`, plus a matching `failures` entry. Audit 2 must keep `buildVerified`, `installationVerified`, `launchVerified`, and `inGameVerified` independent; never infer one from another. Audit 3 must keep `testClassification.realAgent` and `testClassification.simulated` separate.

   Optional evidence flags let external harnesses feed machine-readable results into `run`/`baseline`:

   ```bash
   npm run audit:run -- --audit AUDIT-3 --release 1.4.0 --real-agent-results <path>
   npm run audit:run -- --audit AUDIT-8 --release 1.4.0 --installer-results <path>
   npm run audit:run -- --audit AUDIT-2 --release 1.4.0 --game-evidence <path>
   npm run audit:run -- --audit AUDIT-8 --release 1.4.0 --auth-evidence <path>
   npm run audit:run -- --audit AUDIT-8 --release 1.4.0 --migration-evidence <path>
   npm run audit:run -- --audit AUDIT-4 --release 1.4.0 --two-device-results <path>
   npm run audit:run -- --audit AUDIT-1 --release 1.4.0 --second-device-results <path>
   npm run audit:run -- --audit AUDIT-5 --release 1.4.0 --load-test-results <path>
   npm run audit:run -- --audit AUDIT-6 --release 1.4.0 --knowledge-core-evidence <path>
   ```

5. **Validate results**

   ```bash
   npm run audit:validate -- --file audits/results/1.4.0/AUDIT-2.json
   ```

6. **Generate release certification**

   ```bash
   npm run audit:certify -- --release 1.4.0
   ```

   This writes `AUDIT-9.json`, `certification.json`, and `certification.md` under `audits/results/<release>/`. Exit code is `0` for `PASS`/`CONDITIONAL`, `2` for `BLOCKED`, and `1` for `FAILED` or validation errors.

7. **Generate a full baseline**

   ```bash
   npm run audit:baseline -- --release 1.4.0
   ```

   This runs every mandatory audit except Audit 9, then certifies the release. It is intended for draft/current-state reports; it does not invent real-device or manual evidence.

## Evidence formats

The runner accepts these optional JSON evidence files. All are validated for the fields used by the corresponding checks.

- **Real-agent results** (`--real-agent-results`): an array (or `{ "results": [...] }`) of `{ "agent", "version", "ok", "command", "durationMs", "proof" }`. Audit 3 requires at least three distinct agent implementations with `ok: true` for check 3.2.
- **Installer results** (`--installer-results`): `{ "steps": { "upgrade": { "exitCode": 0 }, "reinstall": { "exitCode": 0 }, "cleanInstall": { "exitCode": 0 } }, "checks": { "afterUpgrade": { "version": "1.4.0", "exeExists": true, "profile": { "handle": "installer_smoke" }, "project": { "slug": "installer-smoke-pack" }, "settings": { "region": "eu-west" } }, "afterLaunch14": { "preload": { "appVersion": "1.4.0" }, "health": { "version": "1.4.0" }, "verify": { "profileFound": true, "projectFound": true, "settings": { "region": "eu-west" } } }, "afterUninstall1": { "dataDirExists": true, "exeRemoved": true, "profile": { "handle": "installer_smoke" }, "project": { "slug": "installer-smoke-pack" }, "settings": { "region": "eu-west" } }, "afterReinstall": { "exeExists": true, "version": "1.4.0" }, "afterLaunchReinstall": { "verify": { ... } }, "afterUninstall2": { ... }, "afterCleanInstall": { "exeExists": true, "version": "1.4.0" }, "afterCleanLaunch": { "verify": { ... } }, "afterCleanUninstall": { ... }, "referenceBefore": { "hash": "...", "fileCount": "..." }, "referenceAfter": { "hash": "...", "fileCount": "..." }, "dataRestored": { "matchesOriginal": true }, "protocolAfterCleanup": "" }, "screenshots": ["..."] }`. The version must match the target release; legacy `afterUpgrade13`/`afterReinstall13` keys are also accepted.
- **Game evidence** (`--game-evidence`): `{ "game", "version", "launch": { "ok": true, "method", "evidence": [...] }, "inGame": { "verified": true, "notes", "evidence": [...] } }`.
- **Network authentication evidence** (`--auth-evidence`): `{ "ok": true, "server": { "host": "0.0.0.0", "lanAddresses": [...] }, "checks": { "unauthenticatedMe": { "rejected": true }, "profileHeaderOnlyMe": { "rejected": true }, "wrongPasswordLogin": { "rejected": true }, "correctPasswordLogin": { "ok": true }, "authenticatedMe": { "ok": true }, "websocketNoToken": { "helloRejected": true }, "websocketBadToken": { "rejected": true }, "websocketGoodToken": { "ok": true }, "logoutRevokesSession": { "revoked": true }, "passwordLoginAfterChange": { "ok": true }, "lanAccess": { "ok": true } } }`.
- **Data migration evidence** (`--migration-evidence`): `{ "ok": true, "source": { "release": "1.3.0", "dbSha256": "...", "profileCount": 7, "projectCount": 1 }, "target": { "release": "1.4.0", "dbSha256": "..." }, "checks": { "profilePreserved": { "ok": true }, "settingsPreserved": { "ok": true }, "projectListPreserved": { "ok": true }, "projectDetailPreserved": { "ok": true }, "projectFilesPreserved": { "ok": true, "files": [...] }, "dbProfilesPreserved": { "ok": true }, "dbProjectsPreserved": { "ok": true }, "dbSettingsPreserved": { "ok": true }, "projectFilesUnchangedOnDisk": { "ok": true }, "authRecordsAdded": { "ok": true } } }`.
- **Two-device results** (`--two-device-results`): `{ "ok": true, "devices": [{ "hostname", "role" }, ...], "checks": { "4.1": { "ok": true }, ... } }` with at least two devices.
- **Second-device results** (`--second-device-results`): `{ "ok": true, "realDevice": true, "device": { "hostname", "os", "machineType": "separate-physical-pc" }, "checks": { "1.1": { "ok": true }, ... } }`.
- **Load-test results** (`--load-test-results`): `{ "realMachines": 2, "loadGenerators": [...], "simulatedClients": [...], "realGameClients": [...], "targets": [{ "players": 256, "connections": 256, "sustainedSeconds": 300, "latencyMs": 0, "jitterMs": 0, "packetLoss": 0, "bandwidthPerPlayerKbps": 0, "serverCpuPercent": 0, "serverMemoryMb": 0, "desyncCount": 0, "lateJoinOk": true, "reconnectOk": true, "serverRecoveryOk": true }] }`. The 256-player claim requires a documented sustained test of at least 300 seconds, not a configuration setting or connection-only test.
- **Knowledge Core evidence** (`--knowledge-core-evidence`): `{ "implemented": true, "checks": { "6.1": { "ok": true }, ... } }`. Until the Knowledge Core exists, these checks remain blocked.

## Current 1.4.0 certification

The generated certification under [`results/1.4.0/`](results/1.4.0/) is **BLOCKED** with `familyBetaReady: false`: 5 audits / 63 checks, **54 passed, 0 failed, 9 blocked, 0 not tested**. Audits 2, 3, 8, and 9 pass with real evidence (Witcher 3 launch/in-game verification, Codex CLI/OpenCode/Aider real-agent runs, network-authentication probe, 1.3.0→1.4.0 migration, installer upgrade/uninstall/reinstall, artifact hashes, and code-signing status). Audit 1 remains blocked only on the checks that require a separate physical Windows PC and two-device collaboration evidence. The app version is 1.4.0.

Evidence files under `audits/results/<release>/evidence/` are auto-detected by `audit:run`/`audit:baseline` when the corresponding `--*-evidence` flag is not supplied: `real-agents/results.json`, `installer/results.json`, `game-evidence.json`, `auth-evidence.json`, `migration-evidence.json`, `two-device-results.json`, `second-device-results.json`, `load-test-results.json`, and `knowledge-core-evidence.json`.

## Schemas and tests

- JSON Schemas: [`schemas/`](schemas/)
- Audit framework tests: `npm run test:audits`
- Evidence logs: `audits/results/<release>/evidence/` (generated by the runner)

## Rules that are never relaxed

- Never convert `blocked` or `not-tested` results into passes.
- Never infer `launchVerified` or `inGameVerified` from build/install success.
- Never report simulated agents as real-agent tests, or simulated clients as real game clients.
- Never claim 256-player capacity from a config setting or a successful connection test.
- Never claim Knowledge Core audits 6/7 pass before the Knowledge Core is implemented and evidenced.
- Never claim Family Beta readiness without Audit 1 passing on a real second device and all mandatory 1.4.0 release audits passing.
