# AUDIT-8 — Security, Recovery and Release Integrity

**Objective:** Audit security, recovery, and release integrity.

- Audit version: 1.0.0
- Mandatory from: 1.4.0
- Checks: 16
- Requires real second device: no

## Evidence requirements

- Archive/import safety, path traversal, executable handling, workspace isolation, permission, and credential-protection test evidence.
- Network authentication status and any outstanding risk.
- Backup/restore, migration, installer upgrade, uninstall/reinstall, and original reference app preservation evidence.
- Release artifact hashes and code-signing status.

## Release rule

No imported code should execute automatically.

## Checks

| ID | Check | Automation | Required evidence |
| --- | --- | --- | --- |
| 8.1 | Imported archive safety | automated | test-report |
| 8.2 | Path traversal protection | automated | test-report |
| 8.3 | Executable-file handling | automated | test-report |
| 8.4 | Agent workspace isolation | automated | test-report |
| 8.5 | Permission enforcement | automated | test-report |
| 8.6 | Credential protection | automated | test-report |
| 8.7 | Network authentication | manual | review, log |
| 8.8 | Backup integrity | automated | test-report |
| 8.9 | Restore correctness | automated | test-report |
| 8.10 | Data migration | manual | log, file |
| 8.11 | Installer upgrade | manual | log, hash, screenshot |
| 8.12 | Uninstall and reinstall | manual | log, hash, screenshot |
| 8.13 | Original reference app preservation | manual | hash, environment, log |
| 8.14 | Release artifact hashes | automated | hash, file |
| 8.15 | Code-signing status | automated | command, file |
| 8.16 | No imported code executes automatically | automated | test-report |

### 8.1 — Imported archive safety

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run upload and Agent Bridge archive inspection tests.

**Pass criteria:** Archive inspection detects unsafe or suspicious content before commit.

**Evidence hints:**
- server-tests.log

### 8.2 — Path traversal protection

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run import tests with traversal paths and verify rejection.

**Pass criteria:** Traversal paths are rejected and never written outside the project.

**Evidence hints:**
- server-tests.log

### 8.3 — Executable-file handling

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run executable-file warning and handling tests.

**Pass criteria:** Executables are flagged and handled safely.

**Evidence hints:**
- server-tests.log

### 8.4 — Agent workspace isolation

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run agent workspace isolation tests.

**Pass criteria:** Agent workspaces are isolated and changes require review.

**Evidence hints:**
- server-tests.log

### 8.5 — Permission enforcement

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run permission enforcement tests for agents and collaboration.

**Pass criteria:** Permissions are enforced for agents and collaborators.

**Evidence hints:**
- server-tests.log

### 8.6 — Credential protection

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run provider/credential handling tests and verify secrets are masked.

**Pass criteria:** Credentials are not exposed in responses or logs.

**Evidence hints:**
- server-tests.log

### 8.7 — Network authentication

- Mandatory: yes
- Automation: manual
- Required evidence types: review, log

**Procedure:** Verify network authentication exists for LAN/online hosting and record its status.

**Pass criteria:** Network endpoints require real authentication and unauthorized access is rejected.

**Evidence hints:**
- Auth design
- Test log

**Notes:** MashForge 1.3.0 has no network authentication layer; the profile header is not authentication.

### 8.8 — Backup integrity

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run install/backup tests and verify backup contents and hashes.

**Pass criteria:** Backups capture original files and remain intact.

**Evidence hints:**
- server-tests.log

### 8.9 — Restore correctness

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run uninstall/restore tests and verify original files are restored.

**Pass criteria:** Restore returns original files to their pre-install state.

**Evidence hints:**
- server-tests.log

### 8.10 — Data migration

- Mandatory: yes
- Automation: manual
- Required evidence types: log, file

**Procedure:** Verify data migration from the previous release preserves profiles, projects, and settings.

**Pass criteria:** Migration preserves data and is recorded with before/after evidence.

**Evidence hints:**
- Migration log
- Data hashes

### 8.11 — Installer upgrade

- Mandatory: yes
- Automation: manual
- Requires release artifacts: yes
- Required evidence types: log, hash, screenshot

**Procedure:** Run the installer upgrade path from the previous release to the target release and record results.

**Pass criteria:** Upgrade succeeds, preserves data, and reports the target version.

**Evidence hints:**
- Installer test results JSON
- Installer log

### 8.12 — Uninstall and reinstall

- Mandatory: yes
- Automation: manual
- Requires release artifacts: yes
- Required evidence types: log, hash, screenshot

**Procedure:** Run uninstall, reinstall, and clean-install/uninstall paths and record results.

**Pass criteria:** Uninstall and reinstall succeed without leftover or missing data.

**Evidence hints:**
- Installer test results JSON
- Installer log

### 8.13 — Original reference app preservation

- Mandatory: yes
- Automation: manual
- Requires release artifacts: yes
- Required evidence types: hash, environment, log

**Procedure:** Verify the original reference app installation and %APPDATA%\<reference app> remain unchanged before and after MashForge install/uninstall.

**Pass criteria:** Reference app executable hash and file count are unchanged.

**Evidence hints:**
- Reference app before/after hashes
- File counts

### 8.14 — Release artifact hashes

- Mandatory: yes
- Automation: automated
- Requires release artifacts: yes
- Required evidence types: hash, file

**Procedure:** Compute SHA-256 for the target release installer, portable executable, and unpacked app.

**Pass criteria:** All expected release artifacts exist and hashes are recorded.

**Evidence hints:**
- Artifact hash table

### 8.15 — Code-signing status

- Mandatory: yes
- Automation: automated
- Requires release artifacts: yes
- Required evidence types: command, file

**Procedure:** Check Authenticode signing status for release artifacts and record it.

**Pass criteria:** Signing status is recorded; unsigned artifacts are documented as a known limitation.

**Evidence hints:**
- Authenticode status

### 8.16 — No imported code executes automatically

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run import/upload tests and verify imported code is never executed automatically.

**Pass criteria:** Imported code requires explicit review/approval and is not auto-executed.

**Evidence hints:**
- server-tests.log
