# AUDIT-7 — Knowledge Core Regression and Reliability

**Objective:** Prove that adding knowledge does not make MashForge less reliable.

- Audit version: 1.0.0
- Mandatory from: 1.6.0
- Checks: 15
- Requires real second device: no
- Requires Knowledge Core implementation: yes

## Evidence requirements

- Unit, adapter-specific, compatibility, build, template, and dependency-conflict test results for accepted contributions.
- Regression comparison against the previous stable Knowledge Core version.
- Versioned snapshots, reproducible retrieval, manifests, regression reports, rollback evidence, and experimental/verified labeling.

## Release rule

Unverified contributions may be searchable as experimental material only and must never be presented as proven solutions.

## Checks

| ID | Check | Automation | Required evidence |
| --- | --- | --- | --- |
| 7.1 | Unit tests for accepted contribution | manual | test-report |
| 7.2 | Adapter-specific tests | manual | test-report |
| 7.3 | Compatibility checks | manual | test-report |
| 7.4 | Applicable build tests | manual | test-report |
| 7.5 | Existing project templates check | manual | test-report |
| 7.6 | Dependency conflicts check | manual | test-report |
| 7.7 | Compare regression results against previous stable Knowledge Core version | manual | test-report, review |
| 7.8 | Versioned knowledge snapshots | manual | file, review |
| 7.9 | Reproducible retrieval results | manual | log, review |
| 7.10 | Contribution manifests | manual | file |
| 7.11 | Regression reports | manual | file, test-report |
| 7.12 | Rollback capability | manual | log, review |
| 7.13 | Unverified contributions searchable as experimental material only, never presented as proven solutions | manual | review, screenshot |
| 7.14 | AI agents distinguish verified knowledge from suggestions and experimental examples | manual | review, log |
| 7.15 | Application changes go through normal code review, testing and release approval | manual | review, test-report |

### 7.1 — Unit tests for accepted contribution

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: test-report

**Procedure:** Run unit tests for each accepted contribution.

**Pass criteria:** Unit tests pass for accepted contributions.

**Evidence hints:**
- Test report

### 7.2 — Adapter-specific tests

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: test-report

**Procedure:** Run adapter-specific tests for contributions that target an adapter.

**Pass criteria:** Adapter-specific tests pass.

**Evidence hints:**
- Test report

### 7.3 — Compatibility checks

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: test-report

**Procedure:** Run compatibility checks against supported game versions and loaders.

**Pass criteria:** Compatibility checks pass or limitations are recorded.

**Evidence hints:**
- Compatibility report

### 7.4 — Applicable build tests

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: test-report

**Procedure:** Run applicable build tests for contributions that produce artifacts.

**Pass criteria:** Build tests pass.

**Evidence hints:**
- Build report

### 7.5 — Existing project templates check

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: test-report

**Procedure:** Verify existing project templates still work after knowledge changes.

**Pass criteria:** Template checks pass.

**Evidence hints:**
- Template test report

### 7.6 — Dependency conflicts check

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: test-report

**Procedure:** Check for dependency conflicts introduced by accepted contributions.

**Pass criteria:** No unresolved dependency conflicts remain.

**Evidence hints:**
- Dependency report

### 7.7 — Compare regression results against previous stable Knowledge Core version

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: test-report, review

**Procedure:** Compare regression results against the previous stable Knowledge Core version.

**Pass criteria:** No regression against the previous stable version.

**Evidence hints:**
- Regression comparison

### 7.8 — Versioned knowledge snapshots

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, review

**Procedure:** Verify knowledge snapshots are versioned and retrievable.

**Pass criteria:** Versioned snapshots exist and can be restored.

**Evidence hints:**
- Snapshot manifest

### 7.9 — Reproducible retrieval results

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: log, review

**Procedure:** Verify retrieval results are reproducible for the same snapshot and query.

**Pass criteria:** Repeated retrieval produces consistent results.

**Evidence hints:**
- Retrieval logs

### 7.10 — Contribution manifests

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file

**Procedure:** Verify contribution manifests are generated and complete.

**Pass criteria:** Manifests list contributions and metadata accurately.

**Evidence hints:**
- Manifest files

### 7.11 — Regression reports

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: file, test-report

**Procedure:** Verify regression reports are generated for knowledge updates.

**Pass criteria:** Regression reports exist and are reviewed.

**Evidence hints:**
- Regression report

### 7.12 — Rollback capability

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: log, review

**Procedure:** Verify knowledge updates can be rolled back to a previous snapshot.

**Pass criteria:** Rollback restores the previous knowledge state.

**Evidence hints:**
- Rollback log

### 7.13 — Unverified contributions searchable as experimental material only, never presented as proven solutions

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: review, screenshot

**Procedure:** Verify unverified contributions are labeled experimental and never presented as proven solutions.

**Pass criteria:** Experimental labeling is enforced in search and presentation.

**Evidence hints:**
- UI screenshot
- Search output

### 7.14 — AI agents distinguish verified knowledge from suggestions and experimental examples

- Mandatory: yes
- Automation: manual
- Requires Knowledge Core: yes
- Required evidence types: review, log

**Procedure:** Verify AI agents distinguish verified knowledge from suggestions and experimental examples.

**Pass criteria:** Agent outputs preserve the verified/suggestion/experimental distinction.

**Evidence hints:**
- Agent output
- Prompt/contract review

### 7.15 — Application changes go through normal code review, testing and release approval

- Mandatory: yes
- Automation: manual
- Required evidence types: review, test-report

**Procedure:** Verify application changes still go through normal code review, testing, and release approval.

**Pass criteria:** Application changes follow the standard review/test/release process.

**Evidence hints:**
- Review record
- Test report
