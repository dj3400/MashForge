import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  AdapterCompatibility,
  AdapterInfo,
  Game,
  LaunchResult,
  ModBuildResult,
  ModInstallRecord,
  ModManifest,
  ModProject,
  ModTemplate,
} from "../../shared/types";
import { zipDirectory } from "./fileBased";
import {
  adapterInfo,
  type AdapterContext,
  type AdapterInstallResult,
  type AdapterValidation,
  type GameAdapter,
  type ScaffoldInput,
  type ScaffoldResult,
} from "./types";
import {
  findExecutable,
  hasCommand,
  installDirectory,
  pathExists,
  pathExistsSync,
  removeDir,
  resolveStardewDir,
  restoreDirectory,
  runCommand,
  spawnDetached,
} from "./util";

const ADAPTER_ID = "stardew-smapi";
const GAME_SLUG = "stardew-valley";

const TEMPLATES: ModTemplate[] = [
  {
    id: "stardew-smapi-mod",
    adapterId: ADAPTER_ID,
    name: "Stardew SMAPI C# mod",
    description: "Creates a real SMAPI C# mod project (manifest.json, .csproj, ModEntry.cs) that logs on day start and adds a console command.",
    modType: "smapi-mod",
    creationLevel: "scaffold",
    files: ["package/manifest.json", "package/MashForgeMod.csproj", "package/ModEntry.cs"],
    buildRequirements: [".NET 6 SDK (dotnet)", "SMAPI installed in the Stardew Valley folder"],
    installMethod: "Copies manifest.json and the built MashForgeMod.dll into <Stardew Valley>/Mods/<slug>/ with backup/restore. Launch through SMAPI.",
    validation: ["manifest.json must contain Name, Author, Version, UniqueID, EntryDll", "MashForgeMod.csproj and ModEntry.cs must exist"],
    limitations: ["Building requires dotnet and SMAPI assemblies; not verified on this PC because they are absent.", "In-game behavior requires launching through SMAPI and testing in-game."],
    requiresTools: ["dotnet", "SMAPI"],
    default: true,
  },
  {
    id: "stardew-content-patcher",
    adapterId: ADAPTER_ID,
    name: "Stardew Content Patcher content pack",
    description: "Creates a real Content Patcher content pack (manifest.json + content.json) that edits an NPC dialogue line. No C# compilation required.",
    modType: "content-pack",
    creationLevel: "native",
    files: ["package/manifest.json", "package/content.json"],
    buildRequirements: ["None — MashForge packages package/ into a deterministic zip."],
    installMethod: "Copies package/ into <Stardew Valley>/Mods/<slug>/ with backup/restore. Requires Pathoschild.ContentPatcher installed in Mods.",
    validation: ["manifest.json must declare ContentPackFor Pathoschild.ContentPatcher", "content.json must have Format and a non-empty Changes array"],
    limitations: ["Requires Content Patcher installed in the game's Mods folder.", "In-game dialogue changes require launching the game and observing the edited line; not verified on this PC."],
    requiresTools: ["Content Patcher (in-game mod)"],
  },
];

function isContentPack(project: Pick<ModProject, "templateId" | "modType" | "manifest">): boolean {
  return project.templateId === "stardew-content-patcher" || project.modType === "content-pack" || project.manifest.modType === "content-pack" || project.manifest.loader === "content-patcher";
}

function hasContentPatcher(gameDir: string): boolean {
  try {
    const modsDir = path.join(gameDir, "Mods");
    const entries = fs.readdirSync(modsDir, { withFileTypes: true });
    return entries.some((entry) => entry.isDirectory() && entry.name.toLowerCase().includes("contentpatcher"));
  } catch {
    return false;
  }
}

function resolveGameDir(game: Game): string | null {
  return resolveStardewDir(game);
}

function buildManifest(input: ScaffoldInput): ModManifest {
  const now = new Date().toISOString();
  const contentPack = input.templateId === "stardew-content-patcher" || input.modType === "content-pack";
  return {
    schemaVersion: 1,
    id: input.projectId,
    name: input.name,
    version: input.version,
    gameSlug: GAME_SLUG,
    adapterId: ADAPTER_ID,
    description: input.description,
    author: { id: input.profile.id, name: input.profile.name, handle: input.profile.handle },
    dependencies: [],
    files: [{ source: "package", target: input.slug, kind: "directory" }],
    installRoot: "Mods",
    launch: { method: "smapi" },
    capabilities: contentPack ? ["content-patcher", "content-pack"] : ["smapi-mod", "csharp", "dotnet-build"],
    loader: contentPack ? "content-patcher" : "smapi",
    modType: contentPack ? "content-pack" : "smapi-mod",
    templateId: contentPack ? "stardew-content-patcher" : "stardew-smapi-mod",
    createdAt: now,
    updatedAt: now,
  };
}

function csproj(gameSlug: string): string {
  return `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net6.0</TargetFramework>
    <LangVersion>latest</LangVersion>
    <Nullable>enable</Nullable>
    <AssemblyName>MashForgeMod</AssemblyName>
    <RootNamespace>MashForgeMod</RootNamespace>
    <EnableDefaultCompileItems>true</EnableDefaultCompileItems>
    <GamePath Condition="'$(GamePath)' == ''">C:\\Program Files (x86)\\Steam\\steamapps\\common\\Stardew Valley</GamePath>
  </PropertyGroup>
  <ItemGroup>
    <Reference Include="StardewModdingAPI">
      <HintPath>$(GamePath)/StardewModdingAPI.dll</HintPath>
      <Private>false</Private>
    </Reference>
    <Reference Include="StardewValley">
      <HintPath>$(GamePath)/StardewValley.dll</HintPath>
      <Private>false</Private>
    </Reference>
  </ItemGroup>
</Project>
`;
}

function modEntry(input: ScaffoldInput): string {
  const command = `mashforge_${input.slug.replace(/[^a-z0-9_]/gi, "_").toLowerCase()}`;
  const safeName = input.name.replace(/"/g, '\\"');
  return `using System;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;

namespace MashForgeMod;

public class ModEntry : Mod
{
    private const string DisplayName = "${safeName}";

    public override void Entry(IModHelper helper)
    {
        helper.Events.GameLoop.DayStarted += OnDayStarted;
        helper.ConsoleCommands.Add("${command}", "MashForge mod: add 100g and print a status line.", OnCommand);
        Monitor.Log($"${safeName} loaded. Run ${command} in the SMAPI console.", LogLevel.Info);
    }

    private void OnDayStarted(object? sender, DayStartedEventArgs e)
    {
        Monitor.Log($"${safeName} is active for day {Game1.Date.TotalDays}.", LogLevel.Trace);
    }

    private void OnCommand(string command, string[] args)
    {
        Game1.player.Money += 100;
        Monitor.Log($"${safeName}: added 100g. Current gold: {Game1.player.Money}.", LogLevel.Info);
    }
}
`;
}

export const stardewAdapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "Stardew Valley SMAPI Mod",
  description:
    "Creates a real SMAPI C# mod project (manifest.json, .csproj, ModEntry.cs). Builds with the .NET SDK against the game's SMAPI assemblies and installs into the Mods folder with backup and restore.",
  gameSlugs: [GAME_SLUG],
  capabilities: { create: true, build: true, install: true, launch: true, import: true, enableDisable: true, dependencies: true, conflictDetection: true },
  requirements: ["Stardew Valley", "SMAPI installed in the game folder", ".NET 6 SDK (dotnet) for C# mods", "Content Patcher for content packs"],
  supportLevel: "partial",
  templates: TEMPLATES,
  creationLevel: "scaffold",
  creationNotes: [
    "Content Patcher content packs are created, validated, zipped, and installed without compiling C#.",
    "SMAPI C# mods are scaffolded and validated; building requires dotnet and SMAPI assemblies, which are not installed on this PC.",
  ],
  supportNotes: [
    "Scaffolds a real SMAPI C# mod (manifest.json, .csproj, ModEntry.cs) and a real Content Patcher content pack (manifest.json, content.json).",
    "Content packs build to a deterministic zip and install without dotnet; C# builds require the .NET 6 SDK and SMAPI assemblies, and launch requires Stardew Valley/SMAPI.",
    "Build and launch are blocked on this PC because dotnet, Stardew Valley, and SMAPI are not installed.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(input: ScaffoldInput): Promise<ScaffoldResult> {
    const manifest = buildManifest(input);
    const contentPack = input.templateId === "stardew-content-patcher" || input.modType === "content-pack";
    if (contentPack) {
      const uniqueId = `MashForge.${input.slug.replace(/[^a-zA-Z0-9]/g, "")}.ContentPatcher`;
      const packManifest = {
        Name: input.name,
        Author: input.profile.name,
        Version: input.version,
        Description: input.description || "A MashForge Content Patcher content pack.",
        UniqueID: uniqueId,
        ContentPackFor: { UniqueID: "Pathoschild.ContentPatcher" },
        MinimumApiVersion: "4.0.0",
        UpdateKeys: [],
      };
      const content = {
        Format: "2.0.0",
        Changes: [
          {
            Action: "EditData",
            Target: "Characters/Dialogue/Abigail",
            Entries: {
              spring_1: `Hey... you look like you've been busy modding. — ${input.name}`,
            },
          },
        ],
      };
      const readme = [
        `# ${input.name}`,
        "",
        input.description || "A MashForge Content Patcher content pack.",
        "",
        "## What this pack does",
        "- Edits Abigail's spring_1 dialogue line through Content Patcher EditData.",
        "",
        "## Requirements",
        "- Stardew Valley with SMAPI and Pathoschild.ContentPatcher installed in the Mods folder.",
        "",
        "## Build",
        "No compiler is required. MashForge packages package/ into a deterministic zip.",
        "",
        "## Install",
        "MashForge copies package/ into <Stardew Valley>/Mods/<slug>/ with a backup.",
        "Launch the game through SMAPI and talk to Abigail in spring to see the edited line.",
        "",
      ].join("\n");
      return {
        manifest,
        files: {
          "mashforge.mod.json": JSON.stringify(manifest, null, 2),
          "README.md": readme,
          "package/manifest.json": JSON.stringify(packManifest, null, 2),
          "package/content.json": JSON.stringify(content, null, 2),
        },
      };
    }
    const smapiManifest = {
      Name: input.name,
      Author: input.profile.name,
      Version: input.version,
      Description: input.description || "A MashForge SMAPI mod.",
      UniqueID: `MashForge.${input.slug.replace(/[^a-zA-Z0-9]/g, "")}`,
      EntryDll: "MashForgeMod.dll",
      MinimumApiVersion: "4.0.0",
      UpdateKeys: [],
    };
    const readme = [
      `# ${input.name}`,
      "",
      input.description || "A MashForge SMAPI mod.",
      "",
      "## What this mod does",
      "- Logs a status line when a new day starts.",
      "- Adds a SMAPI console command `mashforge_<slug>` that gives the player 100g.",
      "",
      "## Build",
      "Requires the .NET 6 SDK and SMAPI installed in the Stardew Valley folder.",
      "MashForge runs `dotnet build package/MashForgeMod.csproj -c Release -p:GamePath=<game folder> -o package/bin`.",
      "",
      "## Install",
      "MashForge copies `manifest.json` and `bin/MashForgeMod.dll` into `<Stardew Valley>/Mods/<slug>/` with a backup.",
      "Launch with SMAPI (`StardewModdingAPI.exe`) from MashForge.",
      "",
    ].join("\n");
    return {
      manifest,
      files: {
        "mashforge.mod.json": JSON.stringify(manifest, null, 2),
        "README.md": readme,
        "package/manifest.json": JSON.stringify(smapiManifest, null, 2),
        "package/MashForgeMod.csproj": csproj(GAME_SLUG),
        "package/ModEntry.cs": modEntry(input),
      },
    };
  },

  async validate(ctx: AdapterContext): Promise<AdapterValidation> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const packageDir = path.join(ctx.projectDir, "package");
    if (isContentPack(ctx.project)) {
      const manifestPath = path.join(packageDir, "manifest.json");
      if (!(await pathExists(manifestPath))) {
        errors.push("package/manifest.json is missing");
      } else {
        try {
          const parsed = JSON.parse(await fsp.readFile(manifestPath, "utf8")) as Record<string, unknown>;
          for (const key of ["Name", "Author", "Version", "UniqueID"]) {
            if (typeof parsed[key] !== "string" || !(parsed[key] as string).trim()) errors.push(`manifest.json is missing ${key}`);
          }
          const contentPackFor = parsed.ContentPackFor as Record<string, unknown> | undefined;
          if (!contentPackFor || contentPackFor.UniqueID !== "Pathoschild.ContentPatcher") {
            errors.push("manifest.json must declare ContentPackFor.UniqueID = Pathoschild.ContentPatcher");
          }
        } catch {
          errors.push("manifest.json is not valid JSON");
        }
      }
      const contentPath = path.join(packageDir, "content.json");
      if (!(await pathExists(contentPath))) {
        errors.push("package/content.json is missing");
      } else {
        try {
          const parsed = JSON.parse(await fsp.readFile(contentPath, "utf8")) as Record<string, unknown>;
          if (typeof parsed.Format !== "string" || !parsed.Format.trim()) errors.push("content.json is missing Format");
          if (!Array.isArray(parsed.Changes) || parsed.Changes.length === 0) errors.push("content.json must contain a non-empty Changes array");
          else {
            for (const change of parsed.Changes) {
              if (!change || typeof change !== "object") {
                errors.push("content.json Changes entries must be objects");
                continue;
              }
              const item = change as Record<string, unknown>;
              if (typeof item.Action !== "string" || typeof item.Target !== "string") errors.push("Each content.json change needs Action and Target");
            }
          }
        } catch {
          errors.push("content.json is not valid JSON");
        }
      }
      const gameDir = resolveGameDir(ctx.game);
      if (!gameDir) warnings.push("Stardew Valley folder not found. Set the game path in Settings → Library & games before installing.");
      else if (!hasContentPatcher(gameDir)) warnings.push("Content Patcher was not found in the Mods folder. Install Pathoschild.ContentPatcher before using this content pack.");
      return { ok: errors.length === 0, errors, warnings };
    }
    const manifestPath = path.join(packageDir, "manifest.json");
    if (!(await pathExists(manifestPath))) {
      errors.push("package/manifest.json is missing");
    } else {
      try {
        const parsed = JSON.parse(await fsp.readFile(manifestPath, "utf8")) as Record<string, unknown>;
        for (const key of ["Name", "Author", "Version", "UniqueID", "EntryDll"]) {
          if (typeof parsed[key] !== "string" || !(parsed[key] as string).trim()) errors.push(`manifest.json is missing ${key}`);
        }
      } catch {
        errors.push("manifest.json is not valid JSON");
      }
    }
    if (!(await pathExists(path.join(packageDir, "MashForgeMod.csproj")))) errors.push("MashForgeMod.csproj is missing");
    if (!(await pathExists(path.join(packageDir, "ModEntry.cs")))) errors.push("ModEntry.cs is missing");
    const gameDir = resolveGameDir(ctx.game);
    if (!gameDir) {
      warnings.push("Stardew Valley folder not found. Set the game path in Settings → Library & games before building or installing.");
    } else if (!findExecutable(gameDir, ["StardewModdingAPI.exe"])) {
      warnings.push("SMAPI (StardewModdingAPI.exe) was not found in the game folder. Install SMAPI before building or launching mods.");
    }
    if (!hasCommand("dotnet")) {
      warnings.push(".NET SDK (dotnet) was not found on PATH. Building this C# mod requires the .NET 6 SDK.");
    }
    return { ok: errors.length === 0, errors, warnings };
  },

  async build(ctx: AdapterContext): Promise<ModBuildResult> {
    if (isContentPack(ctx.project)) {
      const packageDir = path.join(ctx.projectDir, "package");
      if (!(await pathExists(packageDir))) return { ok: false, log: "package/ folder is missing", artifacts: [] };
      const zipPath = path.join(ctx.projectDir, "dist", `${ctx.project.slug}.zip`);
      const result = await zipDirectory(packageDir, zipPath);
      return {
        ok: true,
        log: `Built ${path.basename(zipPath)} (${result.sizeBytes} bytes, ${result.fileCount} files) from package/. Content Patcher content pack; no compiler required. Deterministic zip.`,
        artifacts: [`dist/${ctx.project.slug}.zip`],
      };
    }
    const gameDir = resolveGameDir(ctx.game);
    if (!gameDir) {
      return { ok: false, log: "Stardew Valley folder not found. Set the game path in Settings → Library & games.", artifacts: [] };
    }
    if (!findExecutable(gameDir, ["StardewModdingAPI.exe"])) {
      return { ok: false, log: "SMAPI (StardewModdingAPI.exe) was not found in the game folder. Install SMAPI first.", artifacts: [] };
    }
    if (!hasCommand("dotnet")) {
      return { ok: false, log: ".NET SDK (dotnet) was not found on PATH. Install the .NET 6 SDK to build this mod.", artifacts: [] };
    }
    const projectFile = path.join(ctx.projectDir, "package", "MashForgeMod.csproj");
    if (!(await pathExists(projectFile))) return { ok: false, log: "package/MashForgeMod.csproj is missing", artifacts: [] };
    const outDir = path.join(ctx.projectDir, "package", "bin");
    const result = await runCommand(
      "dotnet",
      ["build", projectFile, "-c", "Release", `-p:GamePath=${gameDir}`, "-o", outDir, "--nologo"],
      ctx.projectDir,
      180_000,
    );
    const dll = path.join(outDir, "MashForgeMod.dll");
    const ok = result.ok && (await pathExists(dll));
    return {
      ok,
      log: result.output || (ok ? "Build succeeded" : "Build failed"),
      artifacts: ok ? ["package/bin/MashForgeMod.dll"] : [],
    };
  },

  async install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult> {
    const gameDir = resolveGameDir(ctx.game);
    if (!gameDir) throw new Error("Stardew Valley folder not found. Set the game path in Settings → Library & games.");
    const packageDir = path.join(ctx.projectDir, "package");
    if (isContentPack(ctx.project)) {
      if (!(await pathExists(path.join(packageDir, "manifest.json")))) throw new Error("package/manifest.json is missing");
      if (!(await pathExists(path.join(packageDir, "content.json")))) throw new Error("package/content.json is missing");
      const targetDir = path.join(gameDir, "Mods", ctx.project.slug);
      const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
      const { files } = await installDirectory(packageDir, targetDir, backupDir, "Mods");
      return {
        ok: true,
        targetDir,
        backupDir,
        installRoot: "Mods",
        files,
        message: `Installed Content Patcher content pack to ${targetDir}`,
      };
    }
    const manifestPath = path.join(packageDir, "manifest.json");
    const dllPath = path.join(packageDir, "bin", "MashForgeMod.dll");
    if (!(await pathExists(manifestPath))) throw new Error("package/manifest.json is missing");
    if (!(await pathExists(dllPath))) throw new Error("Built DLL not found. Run Build first (requires .NET 6 SDK and SMAPI).");
    const staging = path.join(ctx.dataDir, "mod-staging", ctx.profile.id, installId);
    await removeDir(staging);
    await fsp.mkdir(staging, { recursive: true });
    await fsp.copyFile(manifestPath, path.join(staging, "manifest.json"));
    await fsp.copyFile(dllPath, path.join(staging, "MashForgeMod.dll"));
    const targetDir = path.join(gameDir, "Mods", ctx.project.slug);
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
    const { files } = await installDirectory(staging, targetDir, backupDir, "Mods");
    await removeDir(staging);
    return {
      ok: true,
      targetDir,
      backupDir,
      installRoot: "Mods",
      files,
      message: `Installed SMAPI mod to ${targetDir}`,
    };
  },

  async uninstall(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    await restoreDirectory(install);
    const gameDir = resolveGameDir(ctx.game);
    if (gameDir) await removeDir(path.join(gameDir, "Mods", ".mashforge-disabled", ctx.project.slug));
  },

  async enable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const gameDir = resolveGameDir(ctx.game);
    if (!gameDir) throw new Error("Stardew Valley folder not found");
    const disabledPath = path.join(gameDir, "Mods", ".mashforge-disabled", ctx.project.slug);
    if (await pathExists(disabledPath)) {
      await removeDir(install.targetDir);
      await fsp.mkdir(path.dirname(install.targetDir), { recursive: true });
      await fsp.rename(disabledPath, install.targetDir);
    }
  },

  async disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const gameDir = resolveGameDir(ctx.game);
    if (!gameDir) throw new Error("Stardew Valley folder not found");
    if (!(await pathExists(install.targetDir))) return;
    const disabledPath = path.join(gameDir, "Mods", ".mashforge-disabled", ctx.project.slug);
    await fsp.mkdir(path.dirname(disabledPath), { recursive: true });
    await removeDir(disabledPath);
    await fsp.rename(install.targetDir, disabledPath);
  },

  async launch(ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    const gameDir = resolveGameDir(ctx.game);
    if (!gameDir) {
      return { ok: false, method: "none", message: "Stardew Valley folder not found. Set the game path in Settings → Library & games.", launchedAt: new Date().toISOString() };
    }
    const smapi = findExecutable(gameDir, ["StardewModdingAPI.exe"]);
    if (smapi) {
      const result = spawnDetached(smapi, [], gameDir);
      return { ...result, method: "smapi", message: result.ok ? "Launched Stardew Valley through SMAPI" : result.message };
    }
    const gameExe = findExecutable(gameDir, ["Stardew Valley.exe"]);
    if (gameExe) {
      const result = spawnDetached(gameExe, [], gameDir);
      return {
        ...result,
        method: "direct",
        message: result.ok ? "Launched Stardew Valley without SMAPI — install SMAPI to load mods." : result.message,
      };
    }
    return { ok: false, method: "none", message: "Stardew Valley executable not found in the game folder.", launchedAt: new Date().toISOString() };
  },

  compatibility(game: Game, project?: ModProject | null): AdapterCompatibility {
    const dir = resolveGameDir(game);
    const contentPack = project ? isContentPack(project) : false;
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) {
      issues.push("Stardew Valley folder was not found. Set the game path in Settings → Library & games.");
    } else {
      notes.push(`Game folder: ${dir}`);
      const smapi = findExecutable(dir, ["StardewModdingAPI.exe"]);
      if (!smapi) warnings.push("SMAPI was not found in the game folder. Install SMAPI to build and load mods.");
      else notes.push(`SMAPI: ${smapi}`);
      if (contentPack && !hasContentPatcher(dir)) warnings.push("Content Patcher was not found in the Mods folder. Install Pathoschild.ContentPatcher before using this content pack.");
    }
    if (!contentPack && !hasCommand("dotnet")) warnings.push(".NET SDK (dotnet) was not found on PATH; building C# mods is blocked until it is installed.");
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: true,
      gameDetected: Boolean(dir),
      gamePath: dir,
      canCreate: true,
      canBuild: contentPack ? true : Boolean(dir) && hasCommand("dotnet"),
      canInstall: Boolean(dir),
      canLaunch: Boolean(dir),
      issues,
      warnings,
      notes,
      supportLevel: "partial",
      supportNotes: contentPack
        ? [
            "Content Patcher content pack creation, validation, deterministic zip build, and install are implemented without a compiler.",
            "Requires Pathoschild.ContentPatcher in the game's Mods folder; in-game behavior is not verified on this PC.",
          ]
        : [
            "SMAPI C# mod scaffold and manifest validation are implemented; build requires dotnet + SMAPI assemblies and launch requires Stardew Valley/SMAPI.",
            "Build and real launch are unverified on this PC because dotnet, Stardew Valley, and SMAPI are absent.",
          ],
    };
  },
};
