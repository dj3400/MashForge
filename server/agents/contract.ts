import type {
  AdapterCompatibility,
  AgentInstructionStyle,
  Game,
  MashForgeTaskContract,
  ModProject,
} from "../../shared/types";
import { defaultInstallRoot } from "../adapters/generic";

export interface ContractInput {
  project: ModProject;
  game: Game;
  prompt: string;
  compatibility: AdapterCompatibility;
  adapterName: string;
  installRoot?: string | null;
}

export function buildMashForgeContract(input: ContractInput): MashForgeTaskContract {
  const { project, game, prompt, compatibility, adapterName } = input;
  const installRoot = input.installRoot || project.manifest.installRoot || defaultInstallRoot(game.slug);
  const files = project.files.map((file) => file.path).slice(0, 400);
  const moddingEnvironment = [
    `Game: ${game.name} (${game.slug})`,
    `Launcher/source: ${game.launcher || game.source || "unknown"}`,
    `Game install path: ${game.installPath || "not configured"}`,
    `Mods folder: ${game.modsDir || "not configured"}`,
    `Adapter: ${adapterName} (${project.adapterId})`,
    `Install root: ${installRoot}`,
    ...compatibility.notes,
  ];
  const compatibilityRequirements = [
    `Target game slug must remain "${game.slug}".`,
    `Project adapter must remain "${project.adapterId}".`,
    "Keep mashforge.mod.json valid against schemaVersion 1.",
    "Do not introduce dependencies on loaders, SDKs, or game versions that are not present in the compatibility notes.",
    ...compatibility.issues.map((issue) => `Compatibility issue to resolve or report: ${issue}`),
    ...compatibility.warnings.map((warning) => `Compatibility warning: ${warning}`),
  ];
  const buildValidation = [
    "Run MashForge validation after edits and resolve all errors.",
    "Run the adapter build step and report the exact result.",
    ...(project.adapterId === "minecraft-resourcepack"
      ? [
          "Minecraft resource pack: package/pack.mcmeta must be valid JSON with a pack_format and description.",
          "Minecraft resource pack: package/pack.png must be a valid PNG; texture files under package/assets/minecraft/textures must be valid PNGs.",
        ]
      : []),
    ...(project.adapterId === "stardew-smapi"
      ? [
          "Stardew SMAPI: package/manifest.json must contain Name, Author, Version, UniqueID, EntryDll, and MinimumApiVersion.",
          "Stardew SMAPI: build with dotnet against the game's SMAPI assemblies; report missing .NET SDK or SMAPI as a blocker instead of faking a build.",
        ]
      : []),
    ...(project.adapterId === "generic-overlay"
      ? ["Generic overlay: there is no compile step; validate the package folder and manifest, and report that installation depends on the game loading files from the selected folder."]
      : []),
  ];
  const deploymentRestrictions = [
    "Do not edit files inside the game installation directory directly. MashForge installs and uninstalls with backups.",
    "Do not run installers, game executables, or uploaded executables/scripts automatically.",
    "Do not upload proprietary game files or project files to any online service.",
    "Do not write API keys, tokens, passwords, or other secrets into project files, logs, or instruction files.",
    "Keep all changes inside the MashForge project folder.",
  ];
  const backupRollback = [
    "MashForge snapshots the project before this run; the snapshot is the rollback point.",
    "Do not delete or modify .mashforge/history snapshots.",
    "Report every changed, added, or deleted file so the user can review and roll back.",
    "If a change is risky or unverified, prefer a smaller reversible edit and explain the risk.",
  ];
  const reporting = [
    "Summarize what changed and why.",
    "List changed, added, and deleted files.",
    "Report validation and build results with exact errors or warnings.",
    "State any remaining limitations, missing dependencies, or unverified behavior.",
    "Finish only when the requested change is implemented and validated, or clearly report the blocker.",
  ];
  return {
    version: 1,
    projectId: project.id,
    projectName: project.name,
    projectSlug: project.slug,
    game: {
      slug: game.slug,
      name: game.name,
      installPath: game.installPath || null,
      modsDir: game.modsDir || null,
      adapterId: project.adapterId,
      adapterName,
      moddingEnvironment,
    },
    projectStructure: {
      files,
      manifestPath: "mashforge.mod.json",
      adapterId: project.adapterId,
      installRoot,
    },
    request: prompt.trim(),
    behaviorGoals: [
      `Implement the user's requested modification: ${prompt.trim()}`,
      project.description ? `Preserve the project's stated purpose: ${project.description}` : "Preserve the project's existing behavior unless the request explicitly changes it.",
      "Keep the project loadable by the target game through the configured adapter.",
      "Prefer small, reviewable edits over broad rewrites.",
    ],
    compatibilityRequirements,
    buildValidation,
    deploymentRestrictions,
    backupRollback,
    reporting,
    createdAt: new Date().toISOString(),
  };
}

function section(title: string, lines: string[]): string {
  return `## ${title}\n\n${lines.map((line) => `- ${line}`).join("\n")}`;
}

export function renderContractMarkdown(contract: MashForgeTaskContract, style: AgentInstructionStyle = "agents-md"): string {
  const styleLabel: Record<AgentInstructionStyle, string> = {
    "agents-md": "AGENTS.md",
    "claude-md": "CLAUDE.md",
    "conventions-md": "CONVENTIONS.md",
    clinerules: ".clinerules",
    "roo-rules": ".roo/rules",
    "continue-rules": ".continue/rules",
    "system-prompt": "system prompt",
    stdin: "stdin",
  };
  return [
    `# MashForge Task Contract (${styleLabel[style]})`,
    "",
    `This contract is owned by MashForge. The connected agent owns execution. Follow every section; do not replace this contract with a different workflow.`,
    "",
    section("1. Project identity and target game", [
      `Project: ${contract.projectName} (${contract.projectSlug})`,
      `Project ID: ${contract.projectId}`,
      `Target game: ${contract.game.name} (${contract.game.slug})`,
      `Adapter: ${contract.game.adapterName} (${contract.game.adapterId})`,
    ]),
    "",
    section("2. Game installation path and modding environment", contract.game.moddingEnvironment),
    "",
    section("3. Project structure and relevant files", [
      `Manifest: ${contract.projectStructure.manifestPath}`,
      `Adapter: ${contract.projectStructure.adapterId}`,
      `Install root: ${contract.projectStructure.installRoot}`,
      `Files (${contract.projectStructure.files.length}${contract.projectStructure.files.length >= 400 ? "+" : ""}): ${contract.projectStructure.files.join(", ") || "(none yet)"}`,
    ]),
    "",
    section("4. User's requested modification", [contract.request || "(no request text provided)"]),
    "",
    section("5. Required behavior and visual goals", contract.behaviorGoals),
    "",
    section("6. Compatibility requirements", contract.compatibilityRequirements),
    "",
    section("7. Build and validation requirements", contract.buildValidation),
    "",
    section("8. Installation and deployment restrictions", contract.deploymentRestrictions),
    "",
    section("9. Backup and rollback requirements", contract.backupRollback),
    "",
    section("10. Reporting and completion criteria", contract.reporting),
    "",
  ].join("\n");
}

export function instructionFileForStyle(style: AgentInstructionStyle): string {
  switch (style) {
    case "claude-md":
      return "CLAUDE.md";
    case "conventions-md":
      return "CONVENTIONS.md";
    case "clinerules":
      return ".clinerules/mashforge.md";
    case "roo-rules":
      return ".roo/rules/mashforge.md";
    case "continue-rules":
      return ".continue/rules/mashforge.md";
    case "system-prompt":
    case "stdin":
      return ".mashforge/agents/contract.md";
    case "agents-md":
    default:
      return "AGENTS.md";
  }
}

export function renderContractForAgent(
  style: AgentInstructionStyle,
  contract: MashForgeTaskContract,
  overrideFile?: string | null,
): { fileName: string; content: string } {
  return {
    fileName: overrideFile?.trim() || instructionFileForStyle(style),
    content: renderContractMarkdown(contract, style),
  };
}

export function contractSections(markdown: string): Record<string, string> {
  const sections: Record<string, string> = {};
  const parts = markdown.split(/^## /m).slice(1);
  for (const part of parts) {
    const newline = part.indexOf("\n");
    const title = (newline >= 0 ? part.slice(0, newline) : part).trim();
    const body = (newline >= 0 ? part.slice(newline + 1) : "").trim();
    sections[title] = body;
  }
  return sections;
}
