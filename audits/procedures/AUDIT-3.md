# AUDIT-3 — Universal Agent Interoperability

**Objective:** Ensure MashForge remains independent of individual AI providers.

- Audit version: 1.0.0
- Mandatory from: 1.4.0
- Checks: 12
- Requires real second device: no

## Evidence requirements

- Package manifests and zip exports for complete, instructions-only, and selected packages.
- Import previews showing new/modified/deleted/renamed files, conflicts, executable warnings, and suspicious paths.
- Real-agent run results from at least three genuinely different agent implementations, with versions and outcomes.
- Local model connectivity evidence and provider failure/quota/fallback evidence.
- Separate real-agent and simulated-test sections in the audit result.

## Release rule

Real-agent tests must be reported separately from simulated tests; simulated tests do not satisfy real-agent compatibility.

## Checks

| ID | Check | Automation | Required evidence |
| --- | --- | --- | --- |
| 3.1 | Copy to Agent package completeness | automated | test-report |
| 3.2 | Compatibility with different agent implementations | manual | environment, log, file |
| 3.3 | Import of files, reports and archives | automated | test-report |
| 3.4 | UTF-8 and UTF-16 decoding | automated | test-report |
| 3.5 | New, modified, deleted and renamed file detection | automated | test-report |
| 3.6 | Conflict detection | automated | test-report |
| 3.7 | Selective acceptance and rejection | automated | test-report |
| 3.8 | Snapshot and rollback | automated | test-report |
| 3.9 | Local model connectivity | automated | command, environment |
| 3.10 | Provider failure and quota handling | automated | test-report |
| 3.11 | No silent paid-provider fallback | automated | test-report |
| 3.12 | Real-agent tests reported separately from simulated tests | manual | file, review |

### 3.1 — Copy to Agent package completeness

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run Agent Bridge package creation, zip export, and regeneration tests.

**Pass criteria:** All package modes are complete and reproducible.

**Evidence hints:**
- server-tests.log

### 3.2 — Compatibility with different agent implementations

- Mandatory: yes
- Automation: manual
- Requires real agent: yes
- Required evidence types: environment, log, file

**Procedure:** Run the Copy to Agent workflow with at least three genuinely different real agent implementations (prefer at least one local/no-paid-subscription model), recording agent name, version, command, duration, and result.

**Pass criteria:** At least three distinct real agent implementations complete the workflow successfully; results are recorded separately from simulated tests.

**Evidence hints:**
- Real-agent results JSON
- Agent versions
- Run logs

### 3.3 — Import of files, reports and archives

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run Agent Bridge import preview tests for files, reports, and archives.

**Pass criteria:** Import preview handles files, reports, and archives correctly.

**Evidence hints:**
- server-tests.log

### 3.4 — UTF-8 and UTF-16 decoding

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run import tests containing UTF-8 and UTF-16 encoded files.

**Pass criteria:** Both encodings decode correctly without corrupting content.

**Evidence hints:**
- server-tests.log

### 3.5 — New, modified, deleted and renamed file detection

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run import preview tests covering new, modified, deleted, and renamed files.

**Pass criteria:** All four change classes are detected accurately.

**Evidence hints:**
- server-tests.log

### 3.6 — Conflict detection

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run import preview tests with conflicting changes.

**Pass criteria:** Conflicts are detected and reported before acceptance.

**Evidence hints:**
- server-tests.log

### 3.7 — Selective acceptance and rejection

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run selective accept/reject tests and verify only chosen changes are applied.

**Pass criteria:** Accepted changes apply and rejected changes do not.

**Evidence hints:**
- server-tests.log

### 3.8 — Snapshot and rollback

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run snapshot and rollback tests after import acceptance.

**Pass criteria:** Rollback restores the pre-import project state exactly.

**Evidence hints:**
- server-tests.log

### 3.9 — Local model connectivity

- Mandatory: yes
- Automation: automated
- Required evidence types: command, environment

**Procedure:** Probe the configured local model endpoint (Ollama at 127.0.0.1:11434 or LM Studio at 127.0.0.1:1234) and record reachability.

**Pass criteria:** A local model endpoint responds successfully and is recorded as evidence.

**Evidence hints:**
- Endpoint probe log

### 3.10 — Provider failure and quota handling

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run provider error-classification, retry, context-limit, and fallback tests.

**Pass criteria:** Provider failures and quota errors are classified and handled as documented.

**Evidence hints:**
- server-tests.log

### 3.11 — No silent paid-provider fallback

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run provider fallback tests and verify fallback occurs only when explicitly configured.

**Pass criteria:** No silent fallback to a paid provider occurs.

**Evidence hints:**
- server-tests.log

### 3.12 — Real-agent tests reported separately from simulated tests

- Mandatory: yes
- Automation: manual
- Requires real agent: yes
- Required evidence types: file, review

**Procedure:** Verify the audit result separates real-agent runs from simulated tests and that simulated tests are not labeled as real-agent evidence.

**Pass criteria:** Real-agent and simulated test sections are both present and clearly separated; real-agent results exist for this release.

**Evidence hints:**
- Real-agent results JSON
- Audit result testClassification
