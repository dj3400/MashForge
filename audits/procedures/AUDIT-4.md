# AUDIT-4 — Two-Device Collaboration and Hosting

**Objective:** Verify two independent installations can collaborate reliably.

- Audit version: 1.0.0
- Mandatory from: 1.5.0
- Checks: 11
- Requires real second device: yes

## Evidence requirements

- Two independent machine details and network paths.
- Connection, invitation, role, permission, proposal, apply, snapshot, and rollback logs.
- Concurrent-edit and conflict evidence from both devices.
- Disconnect/reconnect, host-restart, persistent-hosting, and network-failure recovery evidence.

## Release rule

Do not mark collaboration or hosting verified based only on localhost tests.

## Checks

| ID | Check | Automation | Required evidence |
| --- | --- | --- | --- |
| 4.1 | Device-to-device connection | manual | environment, log, screenshot |
| 4.2 | Authentication and authorization | automated | test-report |
| 4.3 | Invitation and acceptance | automated | test-report |
| 4.4 | Project access permissions | automated | test-report |
| 4.5 | Concurrent edits | manual | log, file, screenshot |
| 4.6 | Conflict handling | manual | log, file, screenshot |
| 4.7 | Snapshot and rollback | automated | test-report |
| 4.8 | Reconnection after disconnect | manual | log, metrics, screenshot |
| 4.9 | Host restart and session recovery | automated | test-report |
| 4.10 | Persistent hosting | manual | environment, log, metrics |
| 4.11 | Network failure recovery | manual | log, metrics, screenshot |

### 4.1 — Device-to-device connection

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: environment, log, screenshot

**Procedure:** Connect two independent MashForge installations over the intended network path and record both machines and connection details.

**Pass criteria:** Both devices connect and exchange session data successfully.

**Evidence hints:**
- Both machine details
- Connection log
- Screenshots

### 4.2 — Authentication and authorization

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run collaboration role/authorization tests; note that localhost tests do not replace real-device verification.

**Pass criteria:** Roles and authorization rules are enforced in automated tests.

**Evidence hints:**
- server-tests.log

**Notes:** Localhost-only evidence; Audit 4 remains blocked until real-device checks pass.

### 4.3 — Invitation and acceptance

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run invitation/acceptance tests for collaboration sessions.

**Pass criteria:** Invitations can be issued and accepted with correct membership state.

**Evidence hints:**
- server-tests.log

### 4.4 — Project access permissions

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run project access permission tests for members and non-members.

**Pass criteria:** Members receive permitted access and non-members are isolated.

**Evidence hints:**
- server-tests.log

### 4.5 — Concurrent edits

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: log, file, screenshot

**Procedure:** Have two devices edit the same project concurrently and record proposals, conflicts, and resulting state.

**Pass criteria:** Concurrent edits are handled without silent data loss and conflicts are surfaced.

**Evidence hints:**
- Both device logs
- Diff/proposal records

### 4.6 — Conflict handling

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: log, file, screenshot

**Procedure:** Create a real conflict between two devices and verify it is detected, reviewed, and resolved or rejected explicitly.

**Pass criteria:** Conflicts are detected and resolved through explicit review, not silent overwrite.

**Evidence hints:**
- Conflict record
- Resolution log

### 4.7 — Snapshot and rollback

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run collaboration snapshot and rollback tests.

**Pass criteria:** Snapshots capture pre-apply state and rollback restores it.

**Evidence hints:**
- server-tests.log

### 4.8 — Reconnection after disconnect

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: log, metrics, screenshot

**Procedure:** Disconnect one device during a session, reconnect it, and verify session state and membership recover.

**Pass criteria:** Reconnection restores the session without data loss or duplicate membership.

**Evidence hints:**
- Disconnect/reconnect log
- Session state

### 4.9 — Host restart and session recovery

- Mandatory: yes
- Automation: automated
- Required evidence types: test-report

**Procedure:** Run the lobby snapshot/restart recovery test; note that localhost tests do not replace real-device verification.

**Pass criteria:** Host and members are restored after server restart in automated tests.

**Evidence hints:**
- server-tests.log

**Notes:** Localhost-only evidence; real-device hosting recovery still required.

### 4.10 — Persistent hosting

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: environment, log, metrics

**Procedure:** Run a persistent hosted session across devices for the documented duration and record uptime, reconnects, and state.

**Pass criteria:** Hosting remains available for the documented duration and recovers from expected interruptions.

**Evidence hints:**
- Hosting log
- Uptime metrics
- Both device details

### 4.11 — Network failure recovery

- Mandatory: yes
- Automation: manual
- Requires real second device: yes
- Required evidence types: log, metrics, screenshot

**Procedure:** Introduce a network failure between devices and verify detection, recovery, and state consistency.

**Pass criteria:** Network failure is detected and recovered from without silent corruption.

**Evidence hints:**
- Network failure log
- Recovery metrics
