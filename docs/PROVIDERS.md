# Agent providers (1.4.1)

MashForge 1.4.1 adds a priority-ordered provider set to the Agent Manager while keeping the built-in agent, OpenCode, Claude Code, Codex CLI, Aider, Continue, Cline, Roo Code, and custom agents from 1.4.0.

| Provider | Status | Assessment |
| --- | --- | --- |
| Capy | ACCEPTED | Three real device-mode coding tasks and common benchmark passed. |
| DeepAI Code | ACCEPTED | Three real coding tasks passed. |
| FreeCode | ACCEPTED | Three real coding tasks passed through FreeCode Desktop automation. |
| Freebuff | ACCEPTED | Three real coding tasks passed through the Freebuff CLI. |

Status values are exact: `NOT IMPLEMENTED`, `BLOCKED`, `CONNECTED`, `PARTIALLY SUPPORTED`, `FUNCTIONAL`, `ACCEPTED`, `REGRESSION`. A provider is not `ACCEPTED` because it appears in the UI, authenticates, or returns text; acceptance requires real coding work through MashForge with verification.

## Capy (primary)

- **Interface:** official Capy REST API at `https://api.capy.ai/api/v1` with a bearer API key created in Capy under **Settings → API**.
- **Configuration:** add a Capy agent in Agent Manager and set `CAPY_API_KEY` in its environment. `CAPY_PROJECT_ID` is required for cloud mode and for device-mode linked workspaces; `CAPY_DEVICE_ID` selects a paired device; `CAPY_BASE_URL` is for tests or a compatible endpoint. The key is stored only in the agent environment, masked as `***` in API responses, and redacted from errors.
- **Credential status:** the acceptance key is named `MashForge 1.4.1 acceptance` and is stored in the Windows User environment variable `CAPY_API_KEY`; the real MashForge database was not modified. To configure a Capy agent, add the key to its environment in MashForge Agent Manager (or `PATCH /api/agents/:id` with `env`). Do not paste the key into prompts, task packages, docs, logs, screenshots, or reports. To rotate or revoke, update the agent environment or delete the key in Capy; MashForge resets the connection test and acceptance record when the environment changes, so run the connection test again.
- **Cloud mode:** MashForge creates a Copy to Agent package, uploads it through `POST /files`, creates a thread, attaches the package with `POST /threads/{id}/message`, reads `GET /threads/{id}/stream?until=run`, downloads the returned assistant attachment, and imports it through Agent Bridge for diff review and rollback. Thread messages and attachments are paginated; `mashforge-return.zip` is preferred when present.
- **Streaming and errors:** the SSE reader handles LF/CRLF/CR frames, comments, `retry`, `id`, `Last-Event-ID` reconnects, `done`, and `error` frames. API errors parse Capy's `_tag` payloads, include rate-limit retry hints, and redact the API key.
- **Import safety:** conflicting project files stop automatic import and leave the Agent Bridge preview for manual review; executable or suspicious files are not auto-accepted; unchanged archives complete without changes.
- **Device mode:** when `CAPY_DEVICE_ID` is set, MashForge creates a thread with `device: { deviceId, workspace: { kind: "linked", root } }` and `projectId` from `CAPY_PROJECT_ID`, and does not upload a package or import an archive. The paired device must have a linked folder for a repository in the Capy project, and the Capy desktop app must be running and online. Changes are written directly to the linked project workspace and diffed by MashForge.
- **Cancellation:** `POST /threads/{id}/interrupt` plus aborting the local stream.
- **Acceptance status:** `ACCEPTED`. Real acceptance used device mode with the free `particle/particle-1` model because the organization has no Capy credits or plan. Cloud mode remains implemented and mock-tested but was not exercised against the live service. Mock API tests are not real acceptance evidence.

## DeepAI Code (secondary)

- **Interface:** installed DeepAI Code CLI (`deepai.cmd` on Windows). Authentication comes from the signed-in DeepAI Code desktop/CLI account; MashForge does not store a DeepAI API key.
- **Default arguments:** `chat -p {prompt} --output-format stream-json --mode accept-edits`.
- **Shell permission:** when shell access is granted, MashForge changes `accept-edits` to `auto`. Grant shell access only for trusted projects.
- **Model:** set a model in Agent Manager to pass `--model <model>`.
- **Streaming:** parses `start`, `tool_start`, `tool_end`, `message_delta`, and `result` events. A non-completed result marks the run failed.
- **Electron shim:** the DeepAI launcher points at a script inside `server.asar`; MashForge resolves the launcher to the Electron executable plus script so prompts containing quotes are passed safely.
- **Acceptance evidence:** `audits/results/1.4.1/evidence/deepai-code/acceptance.json`.

## FreeCode (third)

- **Interface:** FreeCode Desktop is automated through its bundled desktop preload API (`window.localFreecode`) over Electron remote debugging. MashForge launches an isolated FreeCode instance with a temporary `FREECODE_HOME` and copied sign-in state, injects the MashForge project into the recent-project index, creates a chat, sends the task with full approval mode, polls the turn snapshot, and records tool steps.
- **Authentication:** the signed-in FreeCode Desktop account is required. MashForge does not store a FreeCode token; the temporary FreeCode home is removed after the run.
- **Review and rollback:** MashForge snapshots the project before the run, diffs the result, and supports accept, reject/rollback, cancellation, and recovery.
- **Fallback:** Copy to Agent package creation, export, import preview, selective accept, and rollback remain available.
- **Acceptance evidence:** `audits/results/1.4.1/evidence/freecode/acceptance.json`.

## Freebuff (fourth)

- **Interface:** installed Freebuff CLI 0.2.39. MashForge drives the interactive CLI with `freebuff --cwd <project> --trust-agents` and piped stdin: it waits for the coding-task prompt, sends the task, detects completion when the prompt returns, and terminates the process tree.
- **Authentication:** the signed-in Freebuff CLI account is required. MashForge does not store a Freebuff token.
- **Connection test:** `freebuff doctor` (9 checks passed in the acceptance environment).
- **Review and rollback:** MashForge snapshots the project before the run, diffs the result, and supports accept, reject/rollback, cancellation, and recovery.
- **Fallback:** Copy to Agent package creation, export, import preview, selective accept, and rollback remain available.
- **Acceptance evidence:** `audits/results/1.4.1/evidence/freebuff/acceptance.json`.

## Acceptance and benchmark evidence

- **DeepAI Code acceptance:** three real tasks through MashForge — bug fix (`package/scripts/score.js`, 48.5s rerun after rollback verification), multi-file feature (`en_us.json` + `features.json`, 54.5s), and test/debugging (`format.js` + `format.test.mjs`, 54.0s). All were verified, accepted, and recorded as `ACCEPTED`. Rollback restored the original buggy file; an invalid-model run failed cleanly without changing the project; a long run was cancelled successfully.
- **FreeCode acceptance:** three real tasks through MashForge — bug fix (`package/scripts/score.js`, 53.4s rerun after rollback verification), multi-file feature (`en_us.json` + `features.json`, 180.7s; FreeCode also added `package/pack.png`), and test/debugging (`format.js` + `format.test.mjs`, 60.5s). All were verified and accepted. Rollback restored the original buggy file; cancellation left the project unchanged; a recovery task completed after cancellation.
- **Freebuff acceptance:** three real tasks through MashForge — bug fix (`package/scripts/score.js`, 20.3s rerun after rollback verification), multi-file feature (`en_us.json` + `features.json`, 32.6s), and test/debugging (`format.js` + `format.test.mjs`, 27.6s). All were verified and accepted. Rollback restored the original buggy file; cancellation left the project unchanged; a recovery task completed after cancellation.
- **Capy acceptance:** three real device-mode tasks through MashForge — bug fix (`package/scripts/score.js`, 29.2s first run, rollback restored the original file, 19.5s rerun accepted), multi-file feature (`en_us.json` + `features.json`, 39.0s), and test/debugging (`format.js` + `format.test.mjs`, 37.5s). All were verified and accepted. An invalid-model run failed cleanly with `ModelSelection.Rejected` without changing the project; cancellation interrupted the Capy thread (status `idle`) and rollback restored the project. Evidence: `audits/results/1.4.1/evidence/capy/acceptance.json`.
- **Common benchmark:** DeepAI Code completed the common benchmark in 44.4s, FreeCode in 135.3s, Freebuff in 29.4s, and Capy in 26.7s, each with verified files (`audits/results/1.4.1/evidence/common-benchmark.json`). All four completed 1/1 with 4/4 validation checks; result integration was direct project workspace writes; context handling was not separately instrumented. Capy used device mode with the free `particle/particle-1` model.
- **Capy regression coverage:** `server/__tests__/v141.test.ts` covers missing key, authentication/rate-limit/malformed/network failures, model discovery, upload/thread/message flow, SSE CRLF/comments/retry/Last-Event-ID reconnect, stream errors, pagination, attachment preference, malformed/missing/download-failure imports, unchanged archives, conflict detection, device mode with and without `CAPY_PROJECT_ID`, credential rotation/removal, redaction, cancellation, rollback, and acceptance evidence validation (12 Capy tests). These are mock tests and are not real Capy acceptance evidence.
- **Machine-readable status:** `audits/results/1.4.1/provider-status.json`; per-provider records: `audits/results/1.4.1/evidence/capy/acceptance.json`, `audits/results/1.4.1/evidence/freecode/status.json`, `audits/results/1.4.1/evidence/freebuff/status.json`.
- **Packaged app and installer:** `audits/results/1.4.1/evidence/packaged/results.json` and `audits/results/1.4.1/evidence/installer/results.json` verify the 1.4.1 unpacked, portable, and installer builds, data preservation, reference app preservation, and protocol cleanup.

## Release decision

All four providers — Capy, DeepAI Code, FreeCode, and Freebuff — reached `ACCEPTED` with real execution evidence. **1.4.1 is approved as a release candidate for the provider expansion.** The separate 1.4.0 Family Beta audit remains `BLOCKED` on second-device checks; Family Beta is not ready. No acceptance criterion was weakened to reach this result.
