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
import { makePackIcon } from "../png";
import {
  adapterInfo,
  type AdapterContext,
  type AdapterInstallResult,
  type AdapterValidation,
  type GameAdapter,
  type ScaffoldInput,
  type ScaffoldResult,
} from "./types";
import { readTextSafe, resolveGameDir, steamCommonDirs, writeFileEnsured, zipDirectory } from "./fileBased";
import {
  copyDir,
  hasCommand,
  installDirectory,
  launchGenericGame,
  listFilesRecursive,
  pathExists,
  pathExistsSync,
  removeDir,
  restoreDirectory,
  runCommand,
  safeJoin,
} from "./util";

const ADAPTER_ID = "bepinex-plugins";
const GAME_SLUGS = ["valheim", "risk-of-rain-2", "lethal-company"];

const TEMPLATES: ModTemplate[] = [
  {
    id: "bepinex-plugin",
    adapterId: ADAPTER_ID,
    name: "BepInEx C# plugin",
    description: "Creates a real BepInEx C# plugin project (Plugin.cs, MashForgePlugin.csproj, Thunderstore manifest.json, icon.png).",
    modType: "plugin",
    creationLevel: "scaffold",
    files: ["package/Plugin.cs", "package/MashForgePlugin.csproj", "package/manifest.json", "package/icon.png"],
    buildRequirements: [".NET SDK (dotnet)", "BepInEx core assemblies in the game folder"],
    installMethod: "Copies the built plugin DLLs or BepInEx/Thunderstore package into <game>/BepInEx/plugins/<slug>/ with backup/restore.",
    validation: ["manifest.json must contain name, version_number, description", "A plugin DLL or C# project must exist in package/"],
    limitations: ["Building requires dotnet and BepInEx core assemblies; not verified on this PC because they are absent.", "In-game behavior is not verified on this PC."],
    requiresTools: ["dotnet", "BepInEx"],
    default: true,
  },
  {
    id: "bepinex-config-pack",
    adapterId: ADAPTER_ID,
    name: "BepInEx config pack",
    description: "Creates a config/asset pack with package/BepInEx/config/<slug>.cfg that installs into BepInEx/plugins/<slug>/ without compiling C#.",
    modType: "config-pack",
    creationLevel: "native",
    files: ["package/BepInEx/config/<slug>.cfg", "package/README.md"],
    buildRequirements: ["None — MashForge packages package/ into a deterministic zip."],
    installMethod: "Copies package/ into <game>/BepInEx/plugins/<slug>/ with backup/restore.",
    validation: ["At least one .cfg file must exist under package/BepInEx/config/"],
    limitations: ["Config packs do not include a plugin DLL; they only install files under BepInEx/plugins/<slug>/.", "In-game behavior is not verified on this PC."],
    requiresTools: ["BepInEx (in-game)"],
  },
];

function isConfigPack(project: Pick<ModProject, "templateId" | "modType" | "manifest">): boolean {
  return project.templateId === "bepinex-config-pack" || project.modType === "config-pack" || project.manifest.modType === "config-pack" || project.manifest.loader === "bepinex-config";
}
const GAME_FOLDERS: Record<string, string> = {
  valheim: "Valheim",
  "risk-of-rain-2": "Risk of Rain 2",
  "lethal-company": "Lethal Company",
};

function resolveBepInExGameDir(game: Game): string | null {
  const folder = GAME_FOLDERS[game.slug] || game.name;
  return resolveGameDir(game, steamCommonDirs([folder]));
}

function resolvePluginsDir(game: Game): string | null {
  if (game.modsDir) return game.modsDir;
  const gameDir = resolveBepInExGameDir(game);
  return gameDir ? path.join(gameDir, "BepInEx", "plugins") : null;
}

function resolveDisabledDir(game: Game): string | null {
  const pluginsDir = resolvePluginsDir(game);
  return pluginsDir ? path.join(path.dirname(pluginsDir), "plugins-disabled") : null;
}

function hasBepInEx(gameDir: string): boolean {
  return pathExistsSync(path.join(gameDir, "BepInEx", "core", "BepInEx.dll")) || pathExistsSync(path.join(gameDir, "BepInEx", "plugins"));
}

function buildManifest(input: ScaffoldInput): ModManifest {
  const now = new Date().toISOString();
  const configPack = input.templateId === "bepinex-config-pack" || input.modType === "config-pack";
  return {
    schemaVersion: 1,
    id: input.projectId,
    name: input.name,
    version: input.version,
    gameSlug: input.game.slug,
    adapterId: ADAPTER_ID,
    description: input.description,
    author: { id: input.profile.id, name: input.profile.name, handle: input.profile.handle },
    dependencies: [],
    files: [{ source: "package", target: input.slug, kind: "directory" }],
    installRoot: "BepInEx/plugins",
    launch: { method: "auto" },
    capabilities: configPack ? ["bepinex-config-pack", "config"] : ["bepinex-plugin", "csharp", "thunderstore-package"],
    loader: configPack ? "bepinex-config" : "bepinex",
    modType: configPack ? "config-pack" : "plugin",
    templateId: configPack ? "bepinex-config-pack" : "bepinex-plugin",
    createdAt: now,
    updatedAt: now,
  };
}

function pluginCs(input: ScaffoldInput): string {
  const safeName = input.name.replace(/"/g, '\\"');
  const id = `com.mashforge.${input.slug.replace(/[^a-z0-9]/gi, "").toLowerCase() || "mod"}`;
  return `using BepInEx;
using BepInEx.Logging;

namespace MashForgeMod;

[BepInPlugin("${id}", "${safeName}", "${input.version}")]
public class Plugin : BaseUnityPlugin
{
    internal static ManualLogSource Log = null!;

    private void Awake()
    {
        Log = Logger;
        Log.LogInfo("${safeName} loaded (MashForge).");
    }
}
`;
}

function csproj(gameSlug: string): string {
  const folder = GAME_FOLDERS[gameSlug] || "Game";
  return `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>netstandard2.1</TargetFramework>
    <LangVersion>latest</LangVersion>
    <Nullable>enable</Nullable>
    <AssemblyName>MashForgePlugin</AssemblyName>
    <RootNamespace>MashForgeMod</RootNamespace>
    <EnableDefaultCompileItems>true</EnableDefaultCompileItems>
    <GamePath Condition="'$(GamePath)' == ''">C:\\Program Files (x86)\\Steam\\steamapps\\common\\${folder}</GamePath>
  </PropertyGroup>
  <ItemGroup>
    <Reference Include="BepInEx">
      <HintPath>$(GamePath)/BepInEx/core/BepInEx.dll</HintPath>
      <Private>false</Private>
    </Reference>
  </ItemGroup>
</Project>
`;
}

async function stagePluginFiles(ctx: AdapterContext, installId: string): Promise<string> {
  const packageDir = path.join(ctx.projectDir, "package");
  const staging = path.join(ctx.dataDir, "mod-staging", ctx.profile.id, installId);
  await removeDir(staging);
  await fsp.mkdir(staging, { recursive: true });
  const builtDll = path.join(packageDir, "bin", "MashForgePlugin.dll");
  if (await pathExists(builtDll)) {
    const manifest = path.join(packageDir, "manifest.json");
    if (await pathExists(manifest)) await fsp.copyFile(manifest, path.join(staging, "manifest.json"));
    for (const name of await fsp.readdir(path.join(packageDir, "bin"))) {
      if (/\.(dll|deps\.json|pdb)$/i.test(name)) await fsp.copyFile(path.join(packageDir, "bin", name), path.join(staging, name));
    }
    return staging;
  }
  const nestedCandidates = [path.join(packageDir, "BepInEx", "plugins"), path.join(packageDir, "plugins")];
  for (const candidate of nestedCandidates) {
    if (await pathExists(candidate)) {
      await copyDir(candidate, staging);
      const manifest = path.join(packageDir, "manifest.json");
      if (await pathExists(manifest)) await fsp.copyFile(manifest, path.join(staging, "manifest.json"));
      return staging;
    }
  }
  const files = await listFilesRecursive(packageDir, 5000);
  for (const rel of files) {
    const base = path.posix.basename(rel);
    if (/\.(dll|deps\.json|pdb)$/i.test(base) || base.toLowerCase() === "manifest.json") {
      const target = safeJoin(staging, rel);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      await fsp.copyFile(safeJoin(packageDir, rel), target);
    }
  }
  return staging;
}

export const bepinexAdapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "BepInEx Plugin (Valheim, Risk of Rain 2, Lethal Company)",
  description:
    "Creates a BepInEx C# plugin project and installs BepInEx/Thunderstore plugin packages into BepInEx/plugins with backup/restore and enable/disable.",
  gameSlugs: GAME_SLUGS,
  capabilities: {
    create: true,
    build: true,
    install: true,
    launch: true,
    import: true,
    enableDisable: true,
    loadOrder: false,
    dependencies: true,
    conflictDetection: true,
  },
  requirements: ["Valheim, Risk of Rain 2, or Lethal Company", "BepInEx installed in the game folder", ".NET SDK (dotnet) for building C# plugins"],
  supportLevel: "partial",
  templates: TEMPLATES,
  creationLevel: "scaffold",
  creationNotes: [
    "BepInEx C# plugin projects and config packs are created, validated, and installed into BepInEx/plugins with backup/restore.",
    "Config packs build to a deterministic zip without dotnet; C# plugin builds require dotnet and BepInEx core assemblies, which are not installed on this PC.",
  ],
  supportNotes: [
    "Real BepInEx/Thunderstore package installation into BepInEx/plugins with backup/restore and enable/disable.",
    "Scaffolds a real BepInEx C# plugin project and a config pack; C# building requires dotnet and BepInEx core assemblies, which are not installed on this PC.",
    "Real game launch is unverified on this PC.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(input: ScaffoldInput): Promise<ScaffoldResult> {
    const manifest = buildManifest(input);
    const configPack = input.templateId === "bepinex-config-pack" || input.modType === "config-pack";
    if (configPack) {
      const safeSlug = input.slug.replace(/[^a-z0-9_-]/gi, "_").toLowerCase() || "mod";
      const readme = [
        `# ${input.name}`,
        "",
        input.description || "A MashForge BepInEx config pack.",
        "",
        "## What this is",
        "- A config/asset pack installed under `<game>/BepInEx/plugins/<slug>/`.",
        "- It does not include a plugin DLL.",
        "",
        "## Build and install",
        "MashForge packages package/ into a deterministic zip and copies it into BepInEx/plugins/<slug>/ with a backup.",
        "",
      ].join("\n");
      return {
        manifest,
        files: {
          "mashforge.mod.json": JSON.stringify(manifest, null, 2),
          "README.md": readme,
          "package/README.md": readme,
          [`package/BepInEx/config/${safeSlug}.cfg`]: [
            "[General]",
            "Enabled = true",
            `DisplayName = ${input.name}`,
            `Version = ${input.version}`,
            "",
          ].join("\n"),
        },
      };
    }
    const thunderstore = {
      name: input.name,
      version_number: input.version,
      website_url: "",
      description: input.description || "A MashForge BepInEx plugin.",
      dependencies: [],
    };
    const readme = [
      `# ${input.name}`,
      "",
      input.description || "A MashForge BepInEx plugin.",
      "",
      "## Build",
      "Requires the .NET SDK and BepInEx installed in the game folder.",
      "MashForge runs `dotnet build package/MashForgePlugin.csproj -c Release -p:GamePath=<game folder> -o package/bin`.",
      "",
      "## Install",
      "MashForge copies `manifest.json` and the built plugin DLLs into `<game>/BepInEx/plugins/<slug>/` with a backup.",
      "",
    ].join("\n");
    return {
      manifest,
      files: {
        "mashforge.mod.json": JSON.stringify(manifest, null, 2),
        "README.md": readme,
        "package/manifest.json": JSON.stringify(thunderstore, null, 2),
        "package/README.md": readme,
        "package/icon.png": makePackIcon(`${input.slug}:${input.name}`, 128),
        "package/Plugin.cs": pluginCs(input),
        "package/MashForgePlugin.csproj": csproj(input.game.slug),
      },
    };
  },

  async validate(ctx: AdapterContext): Promise<AdapterValidation> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const packageDir = path.join(ctx.projectDir, "package");
    if (isConfigPack(ctx.project)) {
      const configDir = path.join(packageDir, "BepInEx", "config");
      if (!(await pathExists(configDir))) errors.push("package/BepInEx/config folder is missing");
      else {
        const files = await listFilesRecursive(configDir, 2000);
        if (!files.some((file) => file.toLowerCase().endsWith(".cfg"))) errors.push("No .cfg file found under package/BepInEx/config/");
      }
      const gameDir = resolveBepInExGameDir(ctx.game);
      if (!gameDir) warnings.push(`${ctx.game.name} folder was not found. Set the game path in Settings → Library & games before installing.`);
      else if (!hasBepInEx(gameDir)) warnings.push("BepInEx was not found in the game folder. Install BepInEx before using config packs.");
      return { ok: errors.length === 0, errors, warnings };
    }
    if (!(await pathExists(packageDir))) {
      errors.push("package/ folder is missing");
    } else {
      const manifestPath = path.join(packageDir, "manifest.json");
      if (!(await pathExists(manifestPath))) {
        errors.push("package/manifest.json is missing");
      } else {
        try {
          const parsed = JSON.parse((await readTextSafe(manifestPath)) || "{}") as Record<string, unknown>;
          for (const key of ["name", "version_number", "description"]) {
            if (typeof parsed[key] !== "string" || !(parsed[key] as string).trim()) errors.push(`manifest.json is missing ${key}`);
          }
        } catch {
          errors.push("manifest.json is not valid JSON");
        }
      }
      const files = await listFilesRecursive(packageDir, 5000);
      const hasDll = files.some((file) => file.toLowerCase().endsWith(".dll"));
      const hasSource = files.some((file) => file.toLowerCase().endsWith(".csproj"));
      if (!hasDll && !hasSource) errors.push("No plugin DLL or C# project found in package/");
      if (!hasDll && hasSource) warnings.push("No built plugin DLL found; run Build before installing.");
    }
    const gameDir = resolveBepInExGameDir(ctx.game);
    if (!gameDir) warnings.push(`${ctx.game.name} folder was not found. Set the game path in Settings → Library & games before building or installing.`);
    else if (!hasBepInEx(gameDir)) warnings.push("BepInEx was not found in the game folder. Install BepInEx before using plugins.");
    if (!hasCommand("dotnet")) warnings.push(".NET SDK (dotnet) was not found on PATH; building C# plugins is blocked until it is installed.");
    return { ok: errors.length === 0, errors, warnings };
  },

  async build(ctx: AdapterContext): Promise<ModBuildResult> {
    if (isConfigPack(ctx.project)) {
      const packageDir = path.join(ctx.projectDir, "package");
      if (!(await pathExists(packageDir))) return { ok: false, log: "package/ folder is missing", artifacts: [] };
      const zipPath = path.join(ctx.projectDir, "dist", `${ctx.project.slug}.zip`);
      const result = await zipDirectory(packageDir, zipPath);
      return {
        ok: true,
        log: `Built ${path.basename(zipPath)} (${result.sizeBytes} bytes, ${result.fileCount} files) from package/. BepInEx config pack; no compiler required. Deterministic zip.`,
        artifacts: [`dist/${ctx.project.slug}.zip`],
      };
    }
    const gameDir = resolveBepInExGameDir(ctx.game);
    if (!gameDir) return { ok: false, log: `${ctx.game.name} folder not found. Set the game path in Settings → Library & games.`, artifacts: [] };
    if (!hasBepInEx(gameDir)) return { ok: false, log: "BepInEx was not found in the game folder. Install BepInEx first.", artifacts: [] };
    if (!hasCommand("dotnet")) return { ok: false, log: ".NET SDK (dotnet) was not found on PATH. Install the .NET SDK to build this plugin.", artifacts: [] };
    const projectFile = path.join(ctx.projectDir, "package", "MashForgePlugin.csproj");
    if (!(await pathExists(projectFile))) return { ok: false, log: "package/MashForgePlugin.csproj is missing", artifacts: [] };
    const outDir = path.join(ctx.projectDir, "package", "bin");
    const result = await runCommand("dotnet", ["build", projectFile, "-c", "Release", `-p:GamePath=${gameDir}`, "-o", outDir, "--nologo"], ctx.projectDir, 180_000);
    const dll = path.join(outDir, "MashForgePlugin.dll");
    const ok = result.ok && (await pathExists(dll));
    return { ok, log: result.output || (ok ? "Build succeeded" : "Build failed"), artifacts: ok ? ["package/bin/MashForgePlugin.dll"] : [] };
  },

  async install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult> {
    const gameDir = resolveBepInExGameDir(ctx.game);
    const pluginsDir = resolvePluginsDir(ctx.game);
    if (!gameDir || !pluginsDir) throw new Error(`${ctx.game.name} folder was not found. Set the game path in Settings → Library & games.`);
    if (isConfigPack(ctx.project)) {
      const packageDir = path.join(ctx.projectDir, "package");
      if (!(await pathExists(packageDir))) throw new Error("package/ folder is missing");
      const targetDir = path.join(pluginsDir, ctx.project.slug);
      const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
      const { files } = await installDirectory(packageDir, targetDir, backupDir, "BepInEx/plugins");
      return {
        ok: true,
        targetDir,
        backupDir,
        installRoot: "BepInEx/plugins",
        files,
        message: `Installed BepInEx config pack to ${targetDir}`,
      };
    }
    const staging = await stagePluginFiles(ctx, installId);
    const staged = await listFilesRecursive(staging, 5000);
    if (staged.length === 0) {
      await removeDir(staging);
      throw new Error("No plugin DLL or BepInEx package files found. Build the plugin or import a BepInEx/Thunderstore package.");
    }
    const targetDir = path.join(pluginsDir, ctx.project.slug);
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
    const { files } = await installDirectory(staging, targetDir, backupDir, "BepInEx/plugins");
    await removeDir(staging);
    return {
      ok: true,
      targetDir,
      backupDir,
      installRoot: "BepInEx/plugins",
      files,
      message: `Installed BepInEx plugin to ${targetDir}`,
    };
  },

  async uninstall(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    await restoreDirectory(install);
    const disabled = resolveDisabledDir(ctx.game);
    if (disabled) await removeDir(path.join(disabled, ctx.project.slug));
  },

  async enable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const disabled = resolveDisabledDir(ctx.game);
    if (!disabled) throw new Error("BepInEx plugins folder not found");
    const disabledPath = path.join(disabled, ctx.project.slug);
    if (await pathExists(disabledPath)) {
      await removeDir(install.targetDir);
      await fsp.mkdir(path.dirname(install.targetDir), { recursive: true });
      await fsp.rename(disabledPath, install.targetDir);
    }
  },

  async disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const disabled = resolveDisabledDir(ctx.game);
    if (!disabled) throw new Error("BepInEx plugins folder not found");
    if (!(await pathExists(install.targetDir))) return;
    const disabledPath = path.join(disabled, ctx.project.slug);
    await fsp.mkdir(disabled, { recursive: true });
    await removeDir(disabledPath);
    await fsp.rename(install.targetDir, disabledPath);
  },

  async launch(ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    return launchGenericGame(ctx.game);
  },

  compatibility(game: Game, project?: ModProject | null): AdapterCompatibility {
    const dir = resolveBepInExGameDir(game);
    const pluginsDir = resolvePluginsDir(game);
    const configPack = project ? isConfigPack(project) : false;
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) issues.push(`${game.name} folder was not found. Set the game path in Settings → Library & games.`);
    else {
      notes.push(`Game folder: ${dir}`);
      if (hasBepInEx(dir)) notes.push("BepInEx detected.");
      else warnings.push("BepInEx was not found in the game folder. Install BepInEx before using plugins.");
    }
    if (pluginsDir) notes.push(`Plugins folder: ${pluginsDir}`);
    if (!configPack && !hasCommand("dotnet")) warnings.push(".NET SDK (dotnet) was not found on PATH; building C# plugins is blocked.");
    const canLaunch = Boolean(game.executablePath && pathExistsSync(game.executablePath)) || Boolean(game.steamAppId) || Boolean(dir);
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: true,
      gameDetected: Boolean(dir),
      gamePath: dir,
      canCreate: true,
      canBuild: configPack ? true : Boolean(dir && hasBepInEx(dir) && hasCommand("dotnet")),
      canInstall: Boolean(dir && pluginsDir),
      canLaunch,
      issues,
      warnings,
      notes,
      supportLevel: "partial",
      supportNotes: configPack
        ? [
            "BepInEx config pack creation, validation, deterministic zip build, and install into BepInEx/plugins are implemented without a compiler.",
            "Config packs do not include a plugin DLL; in-game behavior is not verified on this PC.",
          ]
        : [
            "Real BepInEx/Thunderstore package install, backup/restore, and enable/disable.",
            "C# plugin scaffold/build requires dotnet + BepInEx; build is blocked on this PC. Real game launch unverified.",
          ],
    };
  },
};
