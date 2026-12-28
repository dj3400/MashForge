# AUDIT-9 — Release Certification

**Objective:** Every release must publish an audit report containing the required fields and a valid release decision.

- Audit version: 1.0.0
- Mandatory from: 1.4.0
- Checks: 13
- Requires real second device: no

## Evidence requirements

- Generated certification report with audit identifier/version, environment, coverage, passed/failed/blocked/not-tested checks, known limitations, outstanding risks, artifact hashes, and final decision.
- Only PASS, CONDITIONAL, BLOCKED, or FAILED decisions.
- Blocked or untested results never converted into passes.

## Release rule

Every release must publish an audit report containing the required fields and a valid release decision.

## Checks

| ID | Check | Automation | Required evidence |
| --- | --- | --- | --- |
| 9.1 | Audit identifier and version | automated | file |
| 9.2 | Test environment | automated | environment |
| 9.3 | Test coverage | automated | file |
| 9.4 | Passed checks | automated | file |
| 9.5 | Failed checks | automated | file |
| 9.6 | Blocked checks | automated | file |
| 9.7 | Not-tested checks | automated | file |
| 9.8 | Known limitations | automated | file |
| 9.9 | Outstanding risks | automated | file |
| 9.10 | Artifact hashes | automated | hash, file |
| 9.11 | Final release decision | automated | file |
| 9.12 | Allowed release states only | automated | file |
| 9.13 | Never convert blocked or untested results into passes | automated | file, review |

### 9.1 — Audit identifier and version

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** Generate the release certification with a stable certification identifier, release version, and audit version.

**Pass criteria:** Identifier and version fields are present.

**Evidence hints:**
- certification.json

### 9.2 — Test environment

- Mandatory: yes
- Automation: automated
- Required evidence types: environment

**Procedure:** Record host, OS, architecture, Node/app versions, and timestamp in the certification.

**Pass criteria:** Environment fields are present.

**Evidence hints:**
- certification.json

### 9.3 — Test coverage

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** Record mandatory audits and check counts in the certification.

**Pass criteria:** Coverage fields are present and match audit results.

**Evidence hints:**
- certification.json

### 9.4 — Passed checks

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** List passed checks in the certification.

**Pass criteria:** Passed checks section is present.

**Evidence hints:**
- certification.json

### 9.5 — Failed checks

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** List failed checks in the certification.

**Pass criteria:** Failed checks section is present.

**Evidence hints:**
- certification.json

### 9.6 — Blocked checks

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** List blocked checks in the certification.

**Pass criteria:** Blocked checks section is present.

**Evidence hints:**
- certification.json

### 9.7 — Not-tested checks

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** List not-tested checks in the certification.

**Pass criteria:** Not-tested checks section is present.

**Evidence hints:**
- certification.json

### 9.8 — Known limitations

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** List known limitations in the certification.

**Pass criteria:** Known limitations section is present.

**Evidence hints:**
- certification.json

### 9.9 — Outstanding risks

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** List outstanding risks in the certification.

**Pass criteria:** Outstanding risks section is present.

**Evidence hints:**
- certification.json

### 9.10 — Artifact hashes

- Mandatory: yes
- Automation: automated
- Requires release artifacts: yes
- Required evidence types: hash, file

**Procedure:** Record SHA-256 hashes for the target release artifacts.

**Pass criteria:** All expected release artifacts exist and hashes are recorded.

**Evidence hints:**
- certification.json
- release artifacts

### 9.11 — Final release decision

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** Record the final release decision and reasons.

**Pass criteria:** Decision is present and one of PASS, CONDITIONAL, BLOCKED, or FAILED.

**Evidence hints:**
- certification.json

### 9.12 — Allowed release states only

- Mandatory: yes
- Automation: automated
- Required evidence types: file

**Procedure:** Verify the decision uses only the allowed release states.

**Pass criteria:** Decision is PASS, CONDITIONAL, BLOCKED, or FAILED.

**Evidence hints:**
- certification.json

### 9.13 — Never convert blocked or untested results into passes

- Mandatory: yes
- Automation: automated
- Required evidence types: file, review

**Procedure:** Verify the decision is consistent with check results and never treats blocked/not-tested checks as passes.

**Pass criteria:** Decision is BLOCKED or FAILED when any mandatory check is blocked, not-tested, or failed; PASS/CONDITIONAL only when all mandatory checks passed.

**Evidence hints:**
- certification.json
