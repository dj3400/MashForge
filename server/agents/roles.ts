import type { AgentRole, AgentRoleDefinition } from "../../shared/types";

export const AGENT_ROLES: AgentRoleDefinition[] = [
  {
    id: "researcher",
    name: "Researcher",
    shortName: "Research",
    description: "Investigates the game, adapter, existing project files, dependencies, and compatibility constraints before any changes are made.",
    focus: [
      "Understand the target game, adapter, template, and current project structure.",
      "Identify required loaders, SDKs, game versions, dependencies, and compatibility limits.",
      "Find risks, unknowns, and what can and cannot be verified on this machine.",
    ],
    deliverables: [
      "A concise research summary with facts, assumptions, and open questions.",
      "A list of relevant files and external requirements.",
      "A recommended implementation approach with risks and blockers.",
    ],
    instructions: [
      "Do not modify project files unless the task explicitly asks for a research note file.",
      "Separate verified facts from assumptions; never claim in-game behavior you did not test.",
      "Report missing tools, game installs, or loaders as blockers instead of guessing.",
    ],
    defaultTaskTitle: "Research game and project constraints",
    defaultPrompt: "Inspect the project, adapter, template, and compatibility notes. Write a concise research summary with constraints, risks, and a recommended approach.",
    acceptanceCriteria: [
      "Findings are grounded in the files and environment actually inspected.",
      "Blockers and unknowns are called out explicitly.",
      "Recommendations fit the project's adapter and template.",
    ],
  },
  {
    id: "designer",
    name: "Designer",
    shortName: "Design",
    description: "Turns the request into a concrete, reviewable mod design: behavior, data/assets, file plan, compatibility, and acceptance criteria.",
    focus: [
      "Define the player-visible behavior and scope of the change.",
      "Map the design onto the adapter's supported files, formats, and loaders.",
      "Keep the design small enough to implement, validate, and test honestly.",
    ],
    deliverables: [
      "A design document with behavior goals and non-goals.",
      "A file-by-file implementation plan.",
      "Acceptance criteria and verification steps.",
    ],
    instructions: [
      "Do not claim unsupported game features or loaders.",
      "Call out anything that requires external tools such as the Creation Kit, LSLib, dotnet, or a game install.",
      "Prefer reversible, incremental changes over broad rewrites.",
    ],
    defaultTaskTitle: "Design the mod change",
    defaultPrompt: "Write a concrete design for the requested change: behavior, files to add or edit, compatibility constraints, acceptance criteria, and verification steps.",
    acceptanceCriteria: [
      "The design maps to real files and formats supported by the project adapter.",
      "Acceptance criteria are testable and distinguish build, install, launch, and in-game behavior.",
      "Limitations and external tool requirements are explicit.",
    ],
  },
  {
    id: "developer",
    name: "Developer",
    shortName: "Develop",
    description: "Implements the requested change in the project files, follows the adapter/template rules, and runs validation and build when available.",
    focus: [
      "Make real, minimal, reviewable edits inside the project folder.",
      "Keep the manifest, package layout, and template requirements valid.",
      "Run validation and build, and report exact results.",
    ],
    deliverables: [
      "Changed, added, and deleted project files.",
      "Validation and build results with exact errors or warnings.",
      "A short summary of what changed and why.",
    ],
    instructions: [
      "Only edit files inside the project folder; never edit the game installation directly.",
      "Never run installers or executables automatically and never write secrets into project files.",
      "If a build tool is missing, report the blocker instead of faking a build.",
    ],
    defaultTaskTitle: "Implement the mod change",
    defaultPrompt: "Implement the requested change in the project files, keep the manifest valid, and run validation and build if the required tools are available.",
    acceptanceCriteria: [
      "The requested change is implemented in real project files.",
      "Manifest and adapter validation pass or remaining errors are reported.",
      "Build is run and its exact result is reported, or the missing tool is named.",
    ],
  },
  {
    id: "tester",
    name: "Tester",
    shortName: "Test",
    description: "Validates, builds, installs with backups, and records what was actually verified versus blocked or not tested.",
    focus: [
      "Run structure, dependency, build, integrity, install, and uninstall checks where available.",
      "Record exact commands, outputs, and evidence.",
      "Distinguish build verified, installation verified, launch verified, in-game verified, blocked, and not tested.",
    ],
    deliverables: [
      "A test report with each verification stage and its status.",
      "Exact errors, logs, and reproduction steps for failures.",
      "An explicit list of what could not be tested and why.",
    ],
    instructions: [
      "Never report a mod as working merely because files were installed.",
      "Never claim in-game behavior without actually observing it in the game.",
      "Do not modify project files unless the task explicitly asks for a test report file.",
    ],
    defaultTaskTitle: "Validate, build, and test",
    defaultPrompt: "Validate the project, run the build, and report each verification stage honestly: structure, dependencies, build, integrity, install, launch, in-game behavior, and uninstall. Mark unavailable stages as blocked or not tested.",
    acceptanceCriteria: [
      "Every verification stage has an explicit status and evidence.",
      "Failures include exact output and reproduction steps.",
      "In-game behavior is only marked passed if it was actually observed.",
    ],
  },
  {
    id: "reviewer",
    name: "Reviewer",
    shortName: "Review",
    description: "Reviews the project or proposed changes for correctness, compatibility, safety, and honest reporting.",
    focus: [
      "Check changes against the request, adapter rules, and manifest schema.",
      "Look for unsafe paths, executables, secrets, destructive edits, and unsupported claims.",
      "Verify that validation/build/verification claims match evidence.",
    ],
    deliverables: [
      "A review verdict: approve, approve with notes, or request changes.",
      "Findings ordered by severity with file paths and reasons.",
      "Concrete, minimal fixes for each blocking finding.",
    ],
    instructions: [
      "Do not rewrite files unless the task explicitly asks for fixes.",
      "Flag any executable, suspicious script, secret, or unsupported compatibility claim.",
      "Be specific: cite file paths and exact problems.",
    ],
    defaultTaskTitle: "Review changes and verification evidence",
    defaultPrompt: "Review the project files and any reported changes for correctness, compatibility, safety, and honest verification. Report findings by severity and give a verdict.",
    acceptanceCriteria: [
      "Findings cite concrete files and reasons.",
      "Unsupported compatibility or verification claims are flagged.",
      "The verdict clearly says whether the work is ready to accept.",
    ],
  },
];

export function getAgentRole(id: string | undefined | null): AgentRoleDefinition {
  return AGENT_ROLES.find((role) => role.id === id) ?? AGENT_ROLES.find((role) => role.id === "developer")!;
}

export function isAgentRole(value: unknown): value is AgentRole {
  return typeof value === "string" && AGENT_ROLES.some((role) => role.id === value);
}

export function rolePrompt(role: AgentRoleDefinition, prompt: string): string {
  return [
    `Role: ${role.name}`,
    role.description,
    "",
    "Focus:",
    ...role.focus.map((item) => `- ${item}`),
    "",
    "Deliverables:",
    ...role.deliverables.map((item) => `- ${item}`),
    "",
    "Role rules:",
    ...role.instructions.map((item) => `- ${item}`),
    "",
    "Acceptance criteria:",
    ...role.acceptanceCriteria.map((item) => `- ${item}`),
    "",
    "Task:",
    prompt.trim(),
  ].join("\n");
}
