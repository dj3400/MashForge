# AUDIT-6 — Knowledge Core Governance

**Objective:** Ensure MashForge grows more capable through accumulated modding experience without compromising reliability, security or licensing.

- Audit version: 1.0.0
- Mandatory from: 1.5.0
- Checks: 17
- Requires real second device: no
- Requires Knowledge Core implementation: yes

## Evidence requirements

- Contribution records with provenance, license, game compatibility, source, dependencies, validation, review, and compatibility history.
- Stable identifiers and versions for every contribution.
- Duplicate/conflict detection, license rejection, security scanning, review-state separation, immutable history, removal/deprecation/rollback, and no-silent-replacement evidence.

## Release rule

Knowledge Core contributions must be provenance-tracked, license-checked, reviewed, validated, and versioned before reuse.

## Checks

| ID | Check | Automation | Required evidence |
| --- | --- | --- | --- |
| 6.1 | Provenance: originating project, contributor, contribution date | manual | file, review |
| 6.2 | License: explicit license and permitted reuse | manual | file, review |
| 6.3 | Game compatibility: target game, versions, mod loader | manual | file, review |
| 6.4 | Source: original source project and relevant files | manual | file, review |
| 6.5 | Dependencies: required libraries, tools, versions | manual | file, review |
| 6.6 | Validation: automated test results and build results | manual | test-report, file |
| 6.7 | Review: human/automated review status, reviewer, findings | manual | review, file |
| 6.8 | Compatibility history: known compatibility results and regression history | manual | file, review |
| 6.9 | Stable identifier and version for every contribution | manual | file, review |
| 6.10 | Preserve source attribution | manual | file, review |
| 6.11 | Detect duplicate and conflicting contributions | manual | log, review |
| 6.12 | Reject unknown or incompatible licensing from unrestricted reuse | manual | log, review |
| 6.13 | Scan imported code and artifacts for security risks | manual | log, review |
| 6.14 | Separate unreviewed, reviewed, validated and approved contributions | manual | file, review |
| 6.15 | Immutable contribution history | manual | file, review |
| 6.16 | Support removal, deprecation and rollback | manual | log, review |
| 6.17 | Never silently replace previously approved knowledge | manual | log, review |

### 6.1 — Provenance: originating project, contributor, contribution date

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify every contribution records originating project, contributor, and contribution date.

**Pass criteria:** Provenance fields are present and verifiable for every contribution.

**Evidence hints:**
- Contribution manifest

### 6.2 — License: explicit license and permitted reuse

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify every contribution records an explicit license and permitted reuse.

**Pass criteria:** License and reuse permissions are recorded and enforced.

**Evidence hints:**
- Contribution manifest
- License record

### 6.3 — Game compatibility: target game, versions, mod loader

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify every contribution records target game, versions, and mod loader.

**Pass criteria:** Game compatibility metadata is present and accurate.

**Evidence hints:**
- Contribution manifest

### 6.4 — Source: original source project and relevant files

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify every contribution records the original source project and relevant files.

**Pass criteria:** Source attribution and files are recorded.

**Evidence hints:**
- Contribution manifest
- Source files

### 6.5 — Dependencies: required libraries, tools, versions

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify every contribution records required libraries, tools, and versions.

**Pass criteria:** Dependency metadata is present and complete.

**Evidence hints:**
- Contribution manifest

### 6.6 — Validation: automated test results and build results

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: test-report, file

**Procedure:** Verify every contribution records automated test and build results.

**Pass criteria:** Validation results are recorded and reproducible.

**Evidence hints:**
- Validation report

### 6.7 — Review: human/automated review status, reviewer, findings

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: review, file

**Procedure:** Verify every contribution records review status, reviewer, and findings.

**Pass criteria:** Review records are present and findings are resolved or documented.

**Evidence hints:**
- Review record

### 6.8 — Compatibility history: known compatibility results and regression history

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify every contribution records known compatibility results and regression history.

**Pass criteria:** Compatibility and regression history are recorded.

**Evidence hints:**
- Compatibility history

### 6.9 — Stable identifier and version for every contribution

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify every contribution has a stable identifier and version.

**Pass criteria:** Identifiers and versions are stable and unique.

**Evidence hints:**
- Contribution manifest

### 6.10 — Preserve source attribution

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify source attribution is preserved through storage, retrieval, and reuse.

**Pass criteria:** Attribution is never stripped or obscured.

**Evidence hints:**
- Retrieval output
- Contribution manifest

### 6.11 — Detect duplicate and conflicting contributions

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: log, review

**Procedure:** Verify duplicate and conflicting contributions are detected and reported.

**Pass criteria:** Duplicates and conflicts are detected before approval.

**Evidence hints:**
- Detection log

### 6.12 — Reject unknown or incompatible licensing from unrestricted reuse

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: log, review

**Procedure:** Verify contributions with unknown or incompatible licensing are rejected from unrestricted reuse.

**Pass criteria:** Unknown/incompatible licenses cannot enter unrestricted reuse.

**Evidence hints:**
- Rejection log

### 6.13 — Scan imported code and artifacts for security risks

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: log, review

**Procedure:** Verify imported code and artifacts are scanned for security risks.

**Pass criteria:** Security scans run and findings are handled before approval.

**Evidence hints:**
- Security scan report

### 6.14 — Separate unreviewed, reviewed, validated and approved contributions

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify contribution states are separated and enforced.

**Pass criteria:** Unreviewed, reviewed, validated, and approved states are distinct and enforced.

**Evidence hints:**
- State model
- Contribution records

### 6.15 — Immutable contribution history

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify contribution history is immutable and auditable.

**Pass criteria:** History cannot be silently rewritten.

**Evidence hints:**
- History log

### 6.16 — Support removal, deprecation and rollback

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: log, review

**Procedure:** Verify contributions can be removed, deprecated, and rolled back.

**Pass criteria:** Removal, deprecation, and rollback work and are recorded.

**Evidence hints:**
- Lifecycle log

### 6.17 — Never silently replace previously approved knowledge

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: log, review

**Procedure:** Verify approved knowledge is never silently replaced; changes require explicit versioning and approval.

**Pass criteria:** No silent replacement occurs; changes are explicit and versioned.

**Evidence hints:**
- Version history
- Approval log
