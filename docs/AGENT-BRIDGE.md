# MashForge 1.3 — Copy to Agent (Agent Bridge)

Copy to Agent is MashForge's agent-independent workflow for getting real mod work done without requiring a specific agent, a MashForge plugin, an MCP server, an account, an API key, or any special agent installation. MashForge owns project state, snapshots, review, and rollback; the agent only receives a portable package and returns files.

## Provider Copy to Agent workflows (1.4.1)

- **FreeCode** and **Freebuff** now support direct automation through MashForge (FreeCode Desktop preload/CDP automation and Freebuff interactive CLI). Their Agent Manager cards still include a **Copy to Agent** action that creates a package for a chosen project and prompt, then opens Agent Bridge for export and import review as a fallback.
- **Capy** cloud runs use Agent Bridge internally: MashForge creates a package, uploads it to the official Capy API, and imports the returned archive through the same preview/accept/rollback path. The import prefers `mashforge-return.zip`, paginates thread messages and attachments, stops automatic import on conflicts for manual review, and does not auto-accept executable or suspicious files. Capy is **ACCEPTED** with real device-mode evidence; cloud mode remains implemented and mock-tested but was not exercised against the live service because the organization has no Capy credits or plan.
- See [docs/PROVIDERS.md](PROVIDERS.md) for the full provider status matrix.

## Workflow

1. **Create a task** in `/agent-bridge` or the project's **Copy to Agent** tab. Choose a project, role, mode, prompt, and optional notes/agent label.
2. **Download the package zip** (or copy the plain Markdown instructions). Give it to any coding agent, local model, or chat assistant.
3. **Import the result**: upload the returned zip, select returned files, or paste a report. MashForge compares returned files with the task baseline and shows a preview.
4. **Review and accept selectively**: added/modified/deleted/renamed/conflict files are listed with previews. Executables, suspicious scripts, and conflicts are flagged and excluded from default selection. Nothing is written until you accept.
5. **Roll back if needed**: every accepted import creates a project snapshot (or an isolated task snapshot for orchestration tasks) and can be rolled back.

## Package contents

| File | Purpose |
| --- | --- |
| `START-HERE.md` | Plain-language instructions for any agent; explains that no MashForge plugin/account/MCP/special tool is needed and how to return results |
| `TASK.md` | The task title, role, prompt, notes, and acceptance criteria |
| `AGENTS.md` | Portable working rules (stay inside `project/`, do not claim untested behavior, write a report, return changed files) |
| `PROJECT-CONTEXT.md` | Human-readable project/game/adapter/template context and file list |
| `RETURN-CHECKLIST.md` | What to return: changed files under `project/`, `AGENT-REPORT.md`, optional `mashforge-result.json` |
| `mashforge-task.json` | Machine-readable task manifest (task id, project, role, mode, baseline file hashes, return instructions) |
| `context/mashforge.mod.json` | Project manifest snapshot |
| `context/project-files.json` | Baseline file list and hashes |
| `context/adapter.json` | Adapter/template capability snapshot |
| `context/build.json` | Latest build summary when available |
| `context/validation.json` | Latest validation/compatibility snapshot when available |
| `context/verification.json` | Latest verification summary when available |
| `context/history.json` | Recent project lifecycle events |
| `project/...` | Project files (complete mode), selected files (selected mode), or omitted (instructions-only mode) |

Modes:

- **complete** — all project files plus instructions/context. Best when the agent can edit any file.
- **instructions-only** — instructions and context without project source files. Best for research, planning, or when the agent already has the files.
- **selected** — only chosen project files plus instructions/context. Best for focused edits and smaller packages.

## Roles

Roles are provider-independent and available for every task and orchestration task:

| Role | Focus | Typical deliverables |
| --- | --- | --- |
| Researcher | Inspect structure, dependencies, compatibility, and constraints | Findings, risks, implementation plan |
| Designer | Propose behavior, UX/content design, and acceptance criteria | Design plan, file-level change list |
| Developer | Implement the requested change in project files | Changed files, build/validation notes |
| Tester | Validate, build, install/uninstall checks, and reproduce issues | Test report, exact commands/output, what could not be tested |
| Reviewer | Review correctness, compatibility, safety, and honesty | Findings, required fixes, approval/blockers |

## Import preview and safety

- Returned files are unwrapped from `project/` (or a single wrapper folder) and compared with the task baseline and current project files.
- Change detection: `added`, `modified`, `deleted`, `renamed` (auto-detected by matching baseline hashes or explicit `renamedFiles`), `unchanged`, `missing`, `conflict`.
- Conflicts occur when the project file changed after the task package was created; they are flagged and not selected by default.
- Executables/scripts (`.exe`, `.dll`, `.bat`, `.cmd`, `.ps1`, `.sh`, `.jar`, etc.) and suspicious content (MZ headers, PowerShell `-enc`, `Invoke-Expression`, `eval`, etc.) are flagged with reasons. They are **never executed automatically**.
- Missing baseline outputs are listed so you know which files the agent did not return; unchanged files stay as they are in the project.
- `AGENT-REPORT.md` / `mashforge-result.json` at the archive root are read as the report/summary; `mashforge-result.json` can declare `deletedFiles` and `renamedFiles`. UTF-8 (with or without BOM), UTF-16LE/BE with BOM, and BOM-less UTF-16LE text are decoded so Windows PowerShell redirection does not break report/result parsing.
- Unsafe paths (`..`, absolute paths, drive letters, NUL) are rejected with `UNSAFE_PATH`.
- Invalid `mashforge.mod.json` in the returned project is reported as an import error and blocks acceptance.
- Accepting selected files creates a snapshot first; rollback restores the snapshot. Rejecting leaves the project untouched.

## API

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/agent-bridge` | `{ tasks, imports, roles, modes, instructionsVersion }` |
| GET | `/api/agent-bridge/roles` | `{ roles }` |
| GET | `/api/projects/:id/agent-bridge/tasks` | `{ tasks }` |
| POST | `/api/projects/:id/agent-bridge/tasks` | `{ title?, prompt, role?, mode?, files?, includeContext?, agentLabel?, notes? }` → `201 { task }` |
| GET | `/api/agent-bridge/tasks/:id` | `{ task }` with package files, instructions, imports |
| POST | `/api/agent-bridge/tasks/:id/regenerate` | rebuilds package from current project files |
| GET | `/api/agent-bridge/tasks/:id/export` | zip download |
| DELETE | `/api/agent-bridge/tasks/:id` | delete task/package |
| POST | `/api/agent-bridge/tasks/:id/imports` | `{ archiveBase64?, fileName?, files?, reportText? }` → `201 { import }` preview |
| GET | `/api/agent-bridge/imports` | `?projectId=&taskId=` |
| GET | `/api/agent-bridge/imports/:id` | `{ import }` |
| POST | `/api/agent-bridge/imports/:id/accept` | `{ files?, acceptAll?, acceptRisky?, rejectFiles? }` → `{ import, project }` |
| POST | `/api/agent-bridge/imports/:id/reject` | `{ files? }` → `{ import }` |
| POST | `/api/agent-bridge/imports/:id/rollback` | restores snapshot → `{ import, project }` |

WebSocket `agent-bridge:update` events notify the owning profile.

## Multi-Agent integration

- Orchestration tasks can use `mode: "copy-to-agent"` (or `agentId: "copy-to-agent"`). MashForge creates an isolated task work copy and a Copy to Agent package for it; no approved external agent is required.
- Importing an accepted result for a bridge task marks the orchestration task `completed` with the accepted files, sets review to `pending`, and moves the orchestration to `review`.
- Review/accept and merge then work exactly like external-agent tasks, including conflict detection and merge rollback.
- `POST /api/orchestrations/:id/tasks/:taskId/bridge` ensures a bridge task exists for a task.

## Real-world validation

Copy to Agent was validated with three genuinely different real agent implementations and a local model (Ollama `qwen3.5:4b`), not simulated agents:

| Agent | Version | Result |
| --- | --- | --- |
| Codex CLI | 0.180.0 | Exit 0 in 52s; edited `en_us.json`, created proof/report/result, import preview parsed summary, accepted 2 files. Codex wrote report/result as UTF-16LE via PowerShell; MashForge decoded it (UTF-16 BOM support added and tested). |
| OpenCode | 1.19.6 | Exit 0 in 46s; edited `en_us.json`, created proof/report/result, import preview parsed summary, accepted 2 files. |
| Aider | 0.86.2 | Exit 0 in 14s; edited `en_us.json`, created proof/report/result, import preview parsed summary, accepted 2 files. |

Each agent received the same portable package format and required no MashForge plugin, MCP server, account, API key, or special MashForge command. Agent-specific flags (Codex `--oss --local-provider ollama`, OpenCode `--dir`, Aider `--edit-format whole` and `--file` for new files) are agent configuration choices, not MashForge requirements. Full details and caveats are recorded in [RELEASE-CANDIDATE.md](RELEASE-CANDIDATE.md).
