# AUDIT-5 — MashForge Net Multiplayer Capacity

**Objective:** Establish measurable multiplayer reliability.

- Audit version: 1.0.0
- Mandatory from: 1.5.0
- Checks: 14
- Requires real second device: yes
- Requires real multi-machine/load testing: yes

## Evidence requirements

- Real multi-machine test topology and machine specifications.
- Controlled load-generator configuration and real game-client counts reported separately.
- Per-target connection counts, sustained durations, latency, jitter, packet loss, bandwidth, CPU, memory, desync, late-join, reconnect, recovery, and session-duration metrics.
- Documented sustained-load test for any 256-player claim.

## Release rule

A 256-player claim requires documented sustained-load testing, not a configuration setting or a successful connection test.

## Checks

| ID | Check | Automation | Required evidence |
| --- | --- | --- | --- |
| 5.1 | 2-player capacity | manual | metrics, log |
| 5.2 | 8-player capacity | manual | metrics, log |
| 5.3 | 32-player capacity | manual | metrics, log |
| 5.4 | 64-player capacity | manual | metrics, log |
| 5.5 | 128-player capacity | manual | metrics, log |
| 5.6 | 256-player capacity | manual | metrics, log, review |
| 5.7 | Successful connections and sustained concurrent sessions | manual | metrics, log |
| 5.8 | Latency, jitter, packet loss and bandwidth per player | manual | metrics |
| 5.9 | Server CPU and memory | manual | metrics |
| 5.10 | Synchronization correctness and desynchronization frequency | manual | metrics, log |
| 5.11 | Late joining, disconnect/reconnect, server recovery and session duration | manual | metrics, log |
| 5.12 | Real multi-machine testing and controlled load generators | manual | environment, log |
| 5.13 | Simulated clients reported separately from real game clients | manual | review, metrics |
| 5.14 | 256-player claim backed by documented sustained-load testing | manual | review, metrics |

### 5.1 — 2-player capacity

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics, log

**Procedure:** Run a real 2-player session and record sustained duration and reliability metrics.

**Pass criteria:** 2 real players sustain a session for the documented duration without critical failure.

**Evidence hints:**
- Load-test results JSON
- Metrics

### 5.2 — 8-player capacity

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics, log

**Procedure:** Run a real 8-player session and record sustained duration and reliability metrics.

**Pass criteria:** 8 real players sustain a session for the documented duration without critical failure.

**Evidence hints:**
- Load-test results JSON
- Metrics

### 5.3 — 32-player capacity

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics, log

**Procedure:** Run a 32-player load test with real machines and controlled load generators; record metrics.

**Pass criteria:** 32 concurrent players sustain the documented duration within latency/desync thresholds.

**Evidence hints:**
- Load-test results JSON
- Metrics

### 5.4 — 64-player capacity

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics, log

**Procedure:** Run a 64-player load test with real machines and controlled load generators; record metrics.

**Pass criteria:** 64 concurrent players sustain the documented duration within latency/desync thresholds.

**Evidence hints:**
- Load-test results JSON
- Metrics

### 5.5 — 128-player capacity

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics, log

**Procedure:** Run a 128-player load test with real machines and controlled load generators; record metrics.

**Pass criteria:** 128 concurrent players sustain the documented duration within latency/desync thresholds.

**Evidence hints:**
- Load-test results JSON
- Metrics

### 5.6 — 256-player capacity

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics, log, review

**Procedure:** Run a documented sustained 256-player load test with real machines and controlled load generators; record all metrics and review results.

**Pass criteria:** 256 concurrent players sustain the documented duration within latency/desync thresholds; the claim is backed by the sustained-load report.

**Evidence hints:**
- Load-test results JSON
- Sustained-load report

### 5.7 — Successful connections and sustained concurrent sessions

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics, log

**Procedure:** Measure successful connection rate and sustained concurrent sessions for each target.

**Pass criteria:** Connection success and sustained session counts meet the documented target.

**Evidence hints:**
- Load-test results JSON

### 5.8 — Latency, jitter, packet loss and bandwidth per player

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics

**Procedure:** Collect per-player latency, jitter, packet loss, and bandwidth metrics during each load test.

**Pass criteria:** Metrics are recorded for each target and remain within documented thresholds.

**Evidence hints:**
- Load-test results JSON

### 5.9 — Server CPU and memory

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics

**Procedure:** Record server CPU and memory during each load test.

**Pass criteria:** Server resource usage is recorded and remains within documented limits.

**Evidence hints:**
- Load-test results JSON

### 5.10 — Synchronization correctness and desynchronization frequency

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics, log

**Procedure:** Measure synchronization correctness and desynchronization frequency during each load test.

**Pass criteria:** Desynchronization frequency is recorded and within documented thresholds.

**Evidence hints:**
- Load-test results JSON

### 5.11 — Late joining, disconnect/reconnect, server recovery and session duration

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: metrics, log

**Procedure:** Exercise late join, disconnect/reconnect, server recovery, and sustained session duration during load tests.

**Pass criteria:** All scenarios are exercised and recorded without critical failure.

**Evidence hints:**
- Load-test results JSON

### 5.12 — Real multi-machine testing and controlled load generators

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: environment, log

**Procedure:** Document the real multi-machine topology and controlled load-generator setup used for capacity tests.

**Pass criteria:** Tests use real multiple machines and controlled load generators, with topology recorded.

**Evidence hints:**
- Topology document
- Load-generator config

### 5.13 — Simulated clients reported separately from real game clients

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: review, metrics

**Procedure:** Report simulated load-generator clients separately from real game clients in the audit result.

**Pass criteria:** Simulated and real game client counts are separately reported and never conflated.

**Evidence hints:**
- Load-test results JSON
- Audit report

### 5.14 — 256-player claim backed by documented sustained-load testing

- Mandatory: yes
- Automation: manual
- Requires real multi-machine/load testing: yes
- Required evidence types: review, metrics

**Procedure:** Verify any 256-player claim cites a documented sustained-load test, not a configuration setting or connection-only test.

**Pass criteria:** The 256-player claim is supported by documented sustained-load evidence.

**Evidence hints:**
- Sustained-load report
- Audit report
