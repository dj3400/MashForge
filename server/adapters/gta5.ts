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
} from "../../shared/types";
import {
  adapterInfo,
  type AdapterContext,
  type AdapterInstallResult,
  type AdapterValidation,
  type GameAdapter,
  type ScaffoldInput,
  type ScaffoldResult,
} from "./types";
import { resolveGameDir, steamCommonDirs } from "./fileBased";
import {
  disableOverlay,
  enableOverlay,
  installOverlay,
  launchGenericGame,
  listFilesRecursive,
  pathExists,
  pathExistsSync,
  restoreOverlay,
} from "./util";

const ADAPTER_ID = "gta5-scripts";
const GAME_SLUGS = ["gta-v", "grand-theft-auto-v", "gta5"];

function resolveGtaDir(game: Game): string | null {
  return resolveGameDir(game, steamCommonDirs(["Grand Theft Auto V Legacy", "Grand Theft Auto V"]));
}

function detectGtaLoaders(gameDir: string): string[] {
  const loaders: string[] = [];
  if (pathExistsSync(path.join(gameDir, "ScriptHookV.dll"))) loaders.push("ScriptHookV");
  if (pathExistsSync(path.join(gameDir, "ScriptHookVDotNet.asi")) || pathExistsSync(path.join(gameDir, "ScriptHookVDotNet3.dll"))) loaders.push("ScriptHookVDotNet");
  if (pathExistsSync(path.join(gameDir, "LUA.asi"))) loaders.push("Lua Plugin");
  if (pathExistsSync(path.join(gameDir, "scripts"))) loaders.push("scripts folder");
  if (pathExistsSync(path.join(gameDir, "mods"))) loaders.push("mods folder");
  return loaders;
}

function buildManifest(input: ScaffoldInput): ModManifest {
  const now = new Date().toISOString();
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
    files: [{ source: "package", target: ".", kind: "directory" }],
    installRoot: ".",
    launch: { method: "auto" },
    capabilities: ["scripts", "asi", "mods-folder"],
    loader: "scripthookv",
    createdAt: now,
    updatedAt: now,
  };
}

export const gta5Adapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "GTA V Script / ASI Mod (import)",
  description:
    "Imports and installs existing GTA V script/ASI mods into the game folder with per-file backup/restore and enable/disable. Does not create script mods or install .oiv packages.",
  gameSlugs: GAME_SLUGS,
  capabilities: {
    create: false,
    build: false,
    install: true,
    launch: true,
    import: true,
    enableDisable: true,
    loadOrder: false,
    dependencies: true,
    conflictDetection: true,
  },
  requirements: ["GTA V", "Game install folder", "Matching ScriptHookV/ScriptHookVDotNet/Lua plugin for the mod type"],
  supportLevel: "import-export",
  supportNotes: [
    "Real per-file install of existing scripts/ASI/mods-folder files with backup/restore and enable/disable.",
    "No script authoring, .oiv/OpenIV package installation, or load-order management.",
    "GTA Online must not be used with mods; ScriptHookV must match the game version.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(_input: ScaffoldInput): Promise<ScaffoldResult> {
    throw new Error("GTA V script creation is not supported. Import an existing script/ASI mod instead.");
  },

  async validate(ctx: AdapterContext): Promise<AdapterValidation> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) {
      errors.push("package/ folder is missing");
    } else {
      const files = await listFilesRecursive(packageDir, 5000);
      if (files.length === 0) errors.push("package/ has no files to install");
      if (files.some((file) => file.toLowerCase().endsWith(".oiv"))) warnings.push(".oiv packages require OpenIV and are not installed automatically; extract the package or use OpenIV.");
    }
    const gameDir = resolveGtaDir(ctx.game);
    if (!gameDir) warnings.push("GTA V folder was not found. Set the game path in Settings → Library & games before installing.");
    warnings.push("Never use mods in GTA Online. ScriptHookV must match the installed game version.");
    return { ok: errors.length === 0, errors, warnings };
  },

  async build(_ctx: AdapterContext): Promise<ModBuildResult> {
    return { ok: false, log: "GTA V script mods do not have a build step in MashForge. Import an existing script/ASI package.", artifacts: [] };
  },

  async install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult> {
    const gameDir = resolveGtaDir(ctx.game);
    if (!gameDir) throw new Error("GTA V folder was not found. Set the game path in Settings → Library & games.");
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) throw new Error("package/ folder is missing");
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
    const files = await installOverlay(packageDir, gameDir, backupDir);
    return {
      ok: true,
      targetDir: gameDir,
      backupDir,
      installRoot: ".",
      files,
      message: `Installed ${files.length} file${files.length === 1 ? "" : "s"} into ${gameDir}. Do not launch GTA Online with mods enabled.`,
    };
  },

  async uninstall(_ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    await restoreOverlay(install);
  },

  async enable(_ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    await enableOverlay(install);
  },

  async disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    await disableOverlay(install, path.join(ctx.projectDir, "package"));
  },

  async launch(ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    return launchGenericGame(ctx.game);
  },

  compatibility(game: Game, _project?: ModProject | null): AdapterCompatibility {
    const dir = resolveGtaDir(game);
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) issues.push("GTA V folder was not found. Set the game path in Settings → Library & games.");
    else {
      notes.push(`Game folder: ${dir}`);
      const loaders = detectGtaLoaders(dir);
      notes.push(loaders.length ? `Detected: ${loaders.join(", ")}` : "No ScriptHookV/ScriptHookVDotNet/Lua plugin detected yet.");
    }
    warnings.push("Never use mods in GTA Online. ScriptHookV must match the game version; .oiv packages require OpenIV.");
    const canLaunch = Boolean(game.executablePath && pathExistsSync(game.executablePath)) || Boolean(game.steamAppId) || Boolean(dir);
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: true,
      gameDetected: Boolean(dir),
      gamePath: dir,
      canCreate: false,
      canBuild: false,
      canInstall: Boolean(dir),
      canLaunch,
      issues,
      warnings,
      notes,
      supportLevel: "import-export",
      supportNotes: [
        "Real per-file install of existing scripts/ASI/mods files with backup/restore and enable/disable.",
        "No script authoring or .oiv/OpenIV package install; GTA Online is unsupported.",
      ],
    };
  },
};
