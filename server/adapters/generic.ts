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
import {
  disableOverlay,
  enableOverlay,
  installOverlay,
  launchGenericGame,
  pathExists,
  pathExistsSync,
  restoreOverlay,
} from "./util";

const ADAPTER_ID = "generic-overlay";

const DEFAULT_INSTALL_ROOTS: Record<string, string> = {
  minecraft: "resourcepacks",
  "minecraft-java": "resourcepacks",
  "stardew-valley": "Mods",
  skyrim: "Data",
  "skyrim-special-edition": "Data",
  "baldurs-gate-3": "Mods",
  "cyberpunk-2077": "archive/pc/mod",
  "left-4-dead-2": "left4dead2/addons",
  "portal-2": "portal2/maps",
  terraria: "Mods",
  "gta-v": "mods",
  "elden-ring": "mods",
  "the-witcher-3": "mods",
};

export function defaultInstallRoot(gameSlug: string): string {
  return DEFAULT_INSTALL_ROOTS[gameSlug] || "mods";
}

function resolveGameDir(game: Game): string | null {
  if (game.installPath && game.installPath !== "Demo library" && pathExistsSync(game.installPath)) return game.installPath;
  return null;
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
    installRoot: defaultInstallRoot(input.game.slug),
    launch: { method: "auto" },
    capabilities: ["imported-mod", "file-overlay"],
    createdAt: now,
    updatedAt: now,
  };
}

export const genericAdapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "Generic Mod Overlay (imported mods)",
  description:
    "Installs imported mod archives into a game's mod/data folder with per-file backup and restore. Use this for existing mods when a game-specific adapter is not available; compatibility depends on the game loading files from that folder.",
  gameSlugs: ["*"],
  capabilities: { create: false, build: false, install: true, launch: true, import: true, enableDisable: true, dependencies: true, conflictDetection: true },
  requirements: ["A real game install path", "A mod archive compatible with the game's folder layout"],
  supportLevel: "import-export",
  creationLevel: "import-only",
  creationNotes: ["Generic overlay imports existing archives and installs files into a chosen folder. It does not create game-specific mods."],
  supportNotes: [
    "Installs imported mod archives file-by-file into a chosen game folder with per-file backup/restore and enable/disable.",
    "Does not create game-specific mods or integrate with a game loader; only use it when the game loads files from the selected folder.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(_input: ScaffoldInput): Promise<ScaffoldResult> {
    throw new Error("Generic overlay does not create new mods. Import an existing mod archive or choose a game-specific adapter.");
  },

  async validate(ctx: AdapterContext): Promise<AdapterValidation> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) errors.push("package/ folder is missing");
    const gameDir = resolveGameDir(ctx.game);
    if (!gameDir) errors.push("Game install folder was not found. Set the game path in Settings → Library & games.");
    const installRoot = ctx.project.manifest.installRoot || defaultInstallRoot(ctx.game.slug);
    if (!installRoot || installRoot.includes("..")) errors.push("installRoot is invalid");
    warnings.push(`Generic overlay installs into ${installRoot}/. Only use this if ${ctx.game.name} loads mods from that folder.`);
    return { ok: errors.length === 0, errors, warnings };
  },

  async build(_ctx: AdapterContext): Promise<ModBuildResult> {
    return { ok: true, log: "Generic overlay mods do not require a build step.", artifacts: [] };
  },

  async install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult> {
    const gameDir = resolveGameDir(ctx.game);
    if (!gameDir) throw new Error("Game install folder was not found. Set the game path in Settings → Library & games.");
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) throw new Error("package/ folder is missing");
    const installRoot = ctx.project.manifest.installRoot || defaultInstallRoot(ctx.game.slug);
    const targetDir = path.join(gameDir, installRoot);
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId);
    await fsp.mkdir(targetDir, { recursive: true });
    const files = await installOverlay(packageDir, targetDir, backupDir);
    return {
      ok: true,
      targetDir,
      backupDir,
      installRoot,
      files,
      message: `Installed ${files.length} file${files.length === 1 ? "" : "s"} into ${targetDir}`,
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
    const dir = resolveGameDir(game);
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) issues.push("Game install folder was not found. Set the game path in Settings → Library & games.");
    else notes.push(`Game folder: ${dir}`);
    const root = defaultInstallRoot(game.slug);
    notes.push(`Default install folder: ${root}/`);
    warnings.push("Generic overlay: only works if the game loads files from the selected folder. No game-specific loader integration.");
    const canLaunch = Boolean(game.executablePath && pathExistsSync(game.executablePath)) || Boolean(game.steamAppId) || Boolean(dir);
    if (!canLaunch) issues.push("No launch target. Set an executable path or Steam App ID in Settings → Library & games.");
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
        "Imports and installs existing archives into a chosen folder with backup/restore and enable/disable.",
        "No game-specific loader integration or mod creation.",
      ],
    };
  },
};
