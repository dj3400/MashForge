import fsp from "node:fs/promises";
import path from "node:path";
import type {
  AdapterCompatibility,
  AdapterInfo,
  Game,
  LaunchResult,
  ModBuildResult,
  ModInstallRecord,
  ModInstalledFile,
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
  fileSha256,
  launchGenericGame,
  listFilesRecursive,
  pathExists,
  pathExistsSync,
  removeDir,
  safeJoin,
} from "./util";

const ADAPTER_ID = "terraria-tmodloader";
const GAME_SLUGS = ["terraria"];

function resolveTerrariaDir(game: Game): string | null {
  return resolveGameDir(game, steamCommonDirs(["tModLoader"]));
}

function resolveTerrariaModsDir(game: Game): string | null {
  if (game.modsDir) return game.modsDir;
  const gameDir = resolveTerrariaDir(game);
  return gameDir ? path.join(gameDir, "Mods") : null;
}

function resolveTerrariaDisabledDir(game: Game): string | null {
  const modsDir = resolveTerrariaModsDir(game);
  return modsDir ? path.join(path.dirname(modsDir), "Mods-disabled") : null;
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
    installRoot: "Mods",
    launch: { method: "auto" },
    capabilities: ["tmod-import", "tmodloader"],
    loader: "tmodloader",
    createdAt: now,
    updatedAt: now,
  };
}

export const terrariaAdapter: GameAdapter = {
  id: ADAPTER_ID,
  name: "Terraria tModLoader Mod (import)",
  description:
    "Imports and installs existing tModLoader .tmod files into the Mods folder with backup/restore and enable/disable. Does not compile C# mods into .tmod files.",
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
  requirements: ["Terraria with tModLoader", "Existing .tmod mod file"],
  supportLevel: "import-export",
  supportNotes: [
    "Real .tmod installation into the Mods folder with backup/restore and enable/disable.",
    "Does not compile C# tModLoader projects into .tmod files; use tModLoader's ModSources build for authoring.",
    "Real game launch is unverified on this PC.",
  ],
  info(): AdapterInfo {
    return adapterInfo(this);
  },

  async scaffold(_input: ScaffoldInput): Promise<ScaffoldResult> {
    throw new Error("Terraria tModLoader .tmod creation is not supported. Import an existing .tmod file instead.");
  },

  async validate(ctx: AdapterContext): Promise<AdapterValidation> {
    const errors: string[] = [];
    const warnings: string[] = [];
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) {
      errors.push("package/ folder is missing");
    } else {
      const files = await listFilesRecursive(packageDir, 5000);
      if (!files.some((file) => file.toLowerCase().endsWith(".tmod"))) errors.push("No .tmod file found in package/");
    }
    const gameDir = resolveTerrariaDir(ctx.game);
    if (!gameDir) warnings.push("tModLoader folder was not found. Set the game path in Settings → Library & games before installing.");
    return { ok: errors.length === 0, errors, warnings };
  },

  async build(_ctx: AdapterContext): Promise<ModBuildResult> {
    return { ok: false, log: "Terraria tModLoader .tmod compilation is not supported. Build with tModLoader ModSources and import the .tmod file.", artifacts: [] };
  },

  async install(ctx: AdapterContext, installId: string): Promise<AdapterInstallResult> {
    const modsDir = resolveTerrariaModsDir(ctx.game);
    if (!modsDir) throw new Error("tModLoader Mods folder could not be resolved. Set the game path in Settings → Library & games.");
    const packageDir = path.join(ctx.projectDir, "package");
    if (!(await pathExists(packageDir))) throw new Error("package/ folder is missing");
    const tmods = (await listFilesRecursive(packageDir, 5000)).filter((file) => file.toLowerCase().endsWith(".tmod"));
    if (tmods.length === 0) throw new Error("No .tmod file found in package/");
    const backupDir = path.join(ctx.dataDir, "mod-backups", ctx.profile.id, installId, ctx.project.slug);
    await fsp.mkdir(modsDir, { recursive: true });
    const files: ModInstalledFile[] = [];
    for (const rel of tmods) {
      const source = safeJoin(packageDir, rel);
      const base = path.posix.basename(rel);
      const target = path.join(modsDir, base);
      const existed = await pathExists(target);
      let backupPath: string | null = null;
      if (existed) {
        const backup = path.join(backupDir, base);
        await fsp.mkdir(path.dirname(backup), { recursive: true });
        await fsp.copyFile(target, backup);
        backupPath = base;
      }
      await fsp.copyFile(source, target);
      files.push({ target: base, source: rel, backupPath, existed, enabled: true, sha256: await fileSha256(target) });
    }
    return {
      ok: true,
      targetDir: modsDir,
      backupDir,
      installRoot: "Mods",
      files,
      message: `Installed ${files.length} .tmod file${files.length === 1 ? "" : "s"} into ${modsDir}`,
    };
  },

  async uninstall(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const disabled = resolveTerrariaDisabledDir(ctx.game);
    for (const file of install.files) {
      const target = safeJoin(install.targetDir, file.target);
      if (disabled) await fsp.rm(path.join(disabled, file.target), { force: true }).catch(() => undefined);
      if (install.status === "disabled") continue;
      if (file.sha256 && (await pathExists(target))) {
        const current = await fileSha256(target);
        if (current && current !== file.sha256) continue;
      }
      if (file.existed && file.backupPath) {
        const backup = safeJoin(install.backupDir, file.backupPath);
        if (await pathExists(backup)) {
          await fsp.mkdir(path.dirname(target), { recursive: true });
          await fsp.copyFile(backup, target);
          continue;
        }
      }
      await fsp.rm(target, { force: true }).catch(() => undefined);
    }
    await removeDir(install.backupDir);
  },

  async enable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const disabled = resolveTerrariaDisabledDir(ctx.game);
    if (!disabled) throw new Error("tModLoader Mods folder not found");
    for (const file of install.files) {
      const disabledPath = path.join(disabled, file.target);
      if (await pathExists(disabledPath)) {
        const target = safeJoin(install.targetDir, file.target);
        await fsp.mkdir(path.dirname(target), { recursive: true });
        await fsp.copyFile(disabledPath, target);
        await fsp.rm(disabledPath, { force: true });
        file.enabled = true;
      }
    }
  },

  async disable(ctx: AdapterContext, install: ModInstallRecord): Promise<void> {
    const disabled = resolveTerrariaDisabledDir(ctx.game);
    if (!disabled) throw new Error("tModLoader Mods folder not found");
    await fsp.mkdir(disabled, { recursive: true });
    const packageDir = path.join(ctx.projectDir, "package");
    for (const file of install.files) {
      const target = safeJoin(install.targetDir, file.target);
      const disabledPath = path.join(disabled, file.target);
      const source = safeJoin(packageDir, file.source || file.target);
      if (await pathExists(source)) {
        await fsp.mkdir(path.dirname(disabledPath), { recursive: true });
        await fsp.copyFile(source, disabledPath);
      } else if (await pathExists(target)) {
        await fsp.mkdir(path.dirname(disabledPath), { recursive: true });
        await fsp.copyFile(target, disabledPath);
      } else {
        continue;
      }
      if (file.existed && file.backupPath) {
        const backup = safeJoin(install.backupDir, file.backupPath);
        if (await pathExists(backup)) {
          await fsp.mkdir(path.dirname(target), { recursive: true });
          await fsp.copyFile(backup, target);
          file.enabled = false;
          continue;
        }
      }
      await fsp.rm(target, { force: true });
      file.enabled = false;
    }
  },

  async launch(ctx: AdapterContext, _install: ModInstallRecord | null): Promise<LaunchResult> {
    return launchGenericGame(ctx.game);
  },

  compatibility(game: Game, _project?: ModProject | null): AdapterCompatibility {
    const dir = resolveTerrariaDir(game);
    const modsDir = resolveTerrariaModsDir(game);
    const issues: string[] = [];
    const warnings: string[] = [];
    const notes: string[] = [];
    if (!dir) issues.push("tModLoader folder was not found. Set the game path in Settings → Library & games.");
    else notes.push(`tModLoader folder: ${dir}`);
    if (modsDir) notes.push(`Mods folder: ${modsDir}`);
    warnings.push("Existing .tmod files can be installed; C# .tmod compilation is not supported.");
    const canLaunch = Boolean(game.executablePath && pathExistsSync(game.executablePath)) || Boolean(game.steamAppId) || Boolean(dir);
    return {
      adapterId: ADAPTER_ID,
      gameSlug: game.slug,
      supported: true,
      gameDetected: Boolean(dir),
      gamePath: dir,
      canCreate: false,
      canBuild: false,
      canInstall: Boolean(modsDir),
      canLaunch,
      issues,
      warnings,
      notes,
      supportLevel: "import-export",
      supportNotes: [
        "Real .tmod install, backup/restore, and enable/disable.",
        "No C# .tmod compilation; real game launch unverified on this PC.",
      ],
    };
  },
};
